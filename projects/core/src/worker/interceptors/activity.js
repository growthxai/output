import { Context, activityInfo as activityInfoFn, ApplicationFailure } from '@temporalio/activity';
import { CancelledFailure, CompleteAsyncError, TemporalFailure, ensureApplicationFailure } from '@temporalio/common';
import { Storage } from '#async_storage';
import * as Tracing from '#tracing';
import { headersToObject } from './headers.js';
import { ActivitySpecialOutput, BusEventType, METADATA_ACCESS_SYMBOL } from '#consts';
import { mainEventBus } from '#bus';
import { inheritsFromAnyNamedType } from '#helpers/errors';
import { serializeError } from '#helpers/error_serializer';
import { createChildLogger } from '#logger';
import { FatalError, TransparentFatalError } from '#errors';

const log = createChildLogger( 'ActivityInterceptor' );

/*
  This interceptor wraps every activity execution with cross-cutting concerns:

  1. Tracing: records start/end/error events and sets up AsyncLocalStorage context
     so nested operations (e.g. HTTP calls inside steps) can be traced back to the parent activity.

  2. Heartbeating: sends periodic heartbeat signals to Temporal so it can detect dead workers
     without waiting for the full startToCloseTimeout (which can be up to 1h+).
     This is critical during deploys — when a worker restarts, Temporal will notice
     the missing heartbeat within the heartbeatTimeout window and retry the activity
     on a new worker, instead of waiting the entire startToCloseTimeout.

  Context information comes from two sources:
  - Temporal's Activity Context (workflowId, activityId, activityType)
  - Headers injected by the workflow interceptor
*/
export class ActivityExecutionInterceptor {
  constructor( { activities, workflows, useHeartbeat, heartbeatMs } ) {
    // convert activities{} object to a map: activityType:kind
    this.activityKindMap = new Map( Object.entries( activities )
      .map( ( [ type, fn ] ) => ( [ type, fn[METADATA_ACCESS_SYMBOL].type ] ) ) );

    // convert workflows[] array to a map: workflowType/alias.n:path
    this.workflowsPathMap = new Map( workflows.flatMap( ( { name, aliases, path } ) =>
      [ name, ...aliases ?? [] ].map( a => ( [ a, path ] ) )
    ) );

    this.useHeartbeat = useHeartbeat;
    this.heartbeatMs = heartbeatMs;
  };

  async execute( input, next ) {
    const activityInfo = activityInfoFn();
    const { workflowExecution: { runId }, activityId, attempt, activityType, workflowType } = activityInfo;
    const { traceInfo, workflowDetails } = headersToObject( input.headers );
    const outputActivityKind = this.activityKindMap.get( activityType );
    const workflowFilename = this.workflowsPathMap.get( workflowType );
    // Retries reuse the same activityId, so the attempt is appended to keep each attempt a discrete trace entry.
    // Also prefix with the runId to avoid conflict with child workflows.
    const traceId = `${runId}:${activityId}:${attempt}`;

    if ( !outputActivityKind ) {
      throw new Error( `Activity interceptor: activity "${activityType}" was not registered.` );
    }
    if ( !workflowFilename ) {
      throw new Error( `Activity interceptor: workflow "${workflowType}" was not registered.` );
    }

    const state = {
      heartbeat: null,
      nonRetryable: false
    };

    // Adds context accessible information
    const storageContext = {
      parentId: traceId,
      outputActivityKind,
      activityInfo,
      workflowDetails,
      workflowFilename,
      traceInfo
    };

    mainEventBus.emit( BusEventType.ACTIVITY_START, { activityInfo, workflowDetails, outputActivityKind } );
    Tracing.addEventStart( { id: traceId, name: activityType, kind: outputActivityKind, parentId: runId, details: input.args[0], traceInfo } );

    try {
      // Sends heartbeat to communicate that activity is still alive
      state.heartbeat = this.useHeartbeat && setInterval( () => Context.current().heartbeat(), this.heartbeatMs );

      const output = await Storage.runWithContext( async _ => next( input ), storageContext );

      mainEventBus.emit( BusEventType.ACTIVITY_END, { activityInfo, workflowDetails, outputActivityKind } );
      Tracing.addEventEnd( { id: traceId, details: output, traceInfo } );

      return output;

    } catch ( error ) {
      // Record async completion handoff as a trace end without emitting a bus event.
      if ( error instanceof CompleteAsyncError ) {
        Tracing.addEventEnd( { id: traceId, details: ActivitySpecialOutput.ASYNC_HANDOFF, traceInfo } );
        throw error;
      }

      const unwrappedError = error instanceof TransparentFatalError ? error.cause : error;

      Tracing.addEventError( { id: traceId, details: unwrappedError, traceInfo } );
      try {
        const failure = error instanceof TemporalFailure ? error : ApplicationFailure.fromError( unwrappedError, {
          nonRetryable: error instanceof FatalError || inheritsFromAnyNamedType( error, activityInfo.retryPolicy?.nonRetryableErrorTypes ?? [] ),
          details: [ { error: serializeError( unwrappedError, { dropKeys: [ 'stack' ] } ) } ]
        } );
        try {
          const { aborted, reason } = Context.current().cancellationSignal;
          // The worker handles cancellation failures and heartbeat conversion cancellation outside the ordinary failure path.
          if ( !( aborted && ( failure instanceof CancelledFailure || reason?.message === 'HEARTBEAT_DETAILS_CONVERSION_FAILED' ) ) ) {
            // Temporal normalizes ordinary activity failures and its default converter reuses a saved failure proto.
            const applicationFailure = ensureApplicationFailure( failure );
            const failureInfo = applicationFailure.failure ? applicationFailure.failure.applicationFailureInfo : applicationFailure;
            state.nonRetryable = !!failureInfo && ( failureInfo.nonRetryable === true ||
              ( activityInfo.retryPolicy?.nonRetryableErrorTypes ?? [] ).includes( failureInfo.type ?? '' ) );
          }
        } catch ( decisionError ) {
          log.warn( 'Could not work out the retry decision', { activityType, error: serializeError( decisionError, { dropKeys: [ 'stack' ] } ) } );
        }
        throw failure;
      } finally {
        mainEventBus.emit( BusEventType.ACTIVITY_ERROR, {
          activityInfo, workflowDetails, outputActivityKind, error: unwrappedError, nonRetryable: state.nonRetryable
        } );
      }
    } finally {
      clearInterval( state.heartbeat );
    }
  }
};

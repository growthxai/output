import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { ApplicationFailure, CancelledFailure, CompleteAsyncError, ServerFailure } from '@temporalio/common';
import { ActivitySpecialOutput, BusEventType, METADATA_ACCESS_SYMBOL } from '#consts';
import { TransparentFatalError } from '#errors';

const heartbeatMock = vi.hoisted( () => vi.fn() );
const cancellationSignalMock = vi.hoisted( () => ( { aborted: false, reason: undefined } ) );
const runWithContextMock = vi.hoisted( () => vi.fn().mockImplementation( async fn => fn() ) );
const activityInfoMock = vi.hoisted( () => ( {
  workflowExecution: { workflowId: 'wf-1', runId: 'run-1' },
  activityId: 'act-1',
  attempt: 1,
  activityType: 'myWorkflow#myStep',
  workflowType: 'myWorkflow'
} ) );
const traceInfoMock = vi.hoisted( () => ( {
  workflowId: 'wf-1',
  runId: 'run-1',
  workflowType: 'myWorkflow',
  startTime: 1710000000000
} ) );
const workflowDetailsMock = vi.hoisted( () => ( {
  workflowId: 'wf-1',
  runId: 'run-1',
  workflowType: 'myWorkflow',
  firstExecutionRunId: 'run-1',
  startTime: 1710000000000,
  runStartTime: 1710000000000,
  attempt: 1
} ) );

vi.mock( '@temporalio/activity', async importOriginal => {
  const actual = await importOriginal();
  return {
    ...actual,
    activityInfo: () => activityInfoMock,
    Context: {
      current: () => ( {
        info: activityInfoMock,
        cancellationSignal: cancellationSignalMock,
        heartbeat: heartbeatMock
      } )
    }
  };
} );

vi.mock( '#async_storage', () => ( {
  Storage: {
    runWithContext: runWithContextMock
  }
} ) );

const logWarnMock = vi.hoisted( () => vi.fn() );
vi.mock( '#logger', () => ( { createChildLogger: () => ( { warn: logWarnMock } ) } ) );

const addEventStartMock = vi.fn();
const addEventEndMock = vi.fn();
const addEventErrorMock = vi.fn();
vi.mock( '#tracing', () => ( {
  addEventStart: addEventStartMock,
  addEventEnd: addEventEndMock,
  addEventError: addEventErrorMock
} ) );

vi.mock( './headers.js', () => ( {
  headersToObject: () => ( { traceInfo: traceInfoMock, workflowDetails: workflowDetailsMock } )
} ) );

const mainEventBusEmitMock = vi.fn();
vi.mock( '#bus', () => ( { mainEventBus: { emit: mainEventBusEmitMock } } ) );

const makeActivities = () => ( {
  'myWorkflow#myStep': { [METADATA_ACCESS_SYMBOL]: { type: 'step' } }
} );

const makeWorkflows = () => [ { name: 'myWorkflow', path: '/workflows/myWorkflow.js' } ];

const makeInput = () => ( {
  args: [ { someInput: 'data' } ],
  headers: {}
} );

describe( 'ActivityExecutionInterceptor', () => {
  beforeEach( () => {
    vi.clearAllMocks();
    activityInfoMock.workflowType = 'myWorkflow';
    activityInfoMock.workflowExecution.runId = 'run-1';
    activityInfoMock.attempt = 1;
    cancellationSignalMock.aborted = false;
    cancellationSignalMock.reason = undefined;
    delete activityInfoMock.retryPolicy;
    vi.useFakeTimers();
  } );

  afterEach( () => {
    vi.useRealTimers();
  } );

  it( 'records trace start and end events on successful execution', async () => {
    const { ActivityExecutionInterceptor } = await import( './activity.js' );
    const interceptor = new ActivityExecutionInterceptor( { activities: makeActivities(), workflows: makeWorkflows() } );
    const next = vi.fn().mockResolvedValue( { result: 'ok' } );

    await expect( interceptor.execute( makeInput(), next ) ).resolves.toEqual( { result: 'ok' } );
    expect( mainEventBusEmitMock ).toHaveBeenCalledWith(
      BusEventType.ACTIVITY_START,
      { activityInfo: activityInfoMock, workflowDetails: workflowDetailsMock, outputActivityKind: 'step' }
    );
    expect( mainEventBusEmitMock ).toHaveBeenCalledWith(
      BusEventType.ACTIVITY_END,
      { activityInfo: activityInfoMock, workflowDetails: workflowDetailsMock, outputActivityKind: 'step' }
    );
    expect( addEventStartMock ).toHaveBeenCalledWith( {
      id: 'run-1:act-1:1',
      name: 'myWorkflow#myStep',
      kind: 'step',
      parentId: 'run-1',
      details: { someInput: 'data' },
      traceInfo: traceInfoMock
    } );
    expect( addEventEndMock ).toHaveBeenCalledWith( { id: 'run-1:act-1:1', details: { result: 'ok' }, traceInfo: traceInfoMock } );
    expect( addEventErrorMock ).not.toHaveBeenCalled();
    expect( runWithContextMock ).toHaveBeenCalledWith(
      expect.any( Function ),
      expect.objectContaining( {
        parentId: 'run-1:act-1:1',
        activityInfo: activityInfoMock,
        workflowDetails: workflowDetailsMock,
        outputActivityKind: 'step',
        workflowFilename: '/workflows/myWorkflow.js',
        traceInfo: traceInfoMock
      } )
    );
  } );

  it( 'scopes trace ids by attempt so retries do not reuse the same id', async () => {
    const { ActivityExecutionInterceptor } = await import( './activity.js' );
    const interceptor = new ActivityExecutionInterceptor( { activities: makeActivities(), workflows: makeWorkflows() } );
    activityInfoMock.attempt = 3;
    const next = vi.fn().mockResolvedValue( { result: 'ok' } );

    await expect( interceptor.execute( makeInput(), next ) ).resolves.toEqual( { result: 'ok' } );
    expect( addEventStartMock ).toHaveBeenCalledWith( expect.objectContaining( { id: 'run-1:act-1:3', parentId: 'run-1' } ) );
    expect( addEventEndMock ).toHaveBeenCalledWith( expect.objectContaining( { id: 'run-1:act-1:3' } ) );
    expect( runWithContextMock ).toHaveBeenCalledWith(
      expect.any( Function ),
      expect.objectContaining( { parentId: 'run-1:act-1:3' } )
    );
  } );

  it( 'scopes trace ids by run so a child workflow reusing an activityId gets a distinct id', async () => {
    const { ActivityExecutionInterceptor } = await import( './activity.js' );
    const interceptor = new ActivityExecutionInterceptor( { activities: makeActivities(), workflows: makeWorkflows() } );
    const next = vi.fn().mockResolvedValue( { result: 'ok' } );

    // Temporal numbers activityIds per run, so a parent and its child both reach the same 'act-1' on attempt 1.
    await interceptor.execute( makeInput(), next );
    activityInfoMock.workflowExecution.runId = 'run-2';
    await interceptor.execute( makeInput(), next );

    expect( addEventStartMock.mock.calls.map( ( [ { id, parentId } ] ) => ( { id, parentId } ) ) ).toEqual( [
      { id: 'run-1:act-1:1', parentId: 'run-1' },
      { id: 'run-2:act-1:1', parentId: 'run-2' }
    ] );
  } );

  it( 'wraps native errors with serialized details', async () => {
    const { ActivityExecutionInterceptor } = await import( './activity.js' );
    const interceptor = new ActivityExecutionInterceptor( { activities: makeActivities(), workflows: makeWorkflows() } );
    const error = new Error( 'step failed' );
    error.code = 'ESTEP';
    const next = vi.fn().mockRejectedValue( error );

    const thrown = await interceptor.execute( makeInput(), next ).catch( e => e );

    expect( thrown ).toBeInstanceOf( ApplicationFailure );
    expect( thrown ).toMatchObject( {
      message: 'step failed',
      type: 'Error',
      details: [ {
        error: {
          name: 'Error',
          message: 'step failed',
          code: 'ESTEP'
        }
      } ],
      cause: undefined,
      nonRetryable: false
    } );
    expect( mainEventBusEmitMock ).toHaveBeenCalledWith( BusEventType.ACTIVITY_ERROR, {
      activityInfo: activityInfoMock,
      workflowDetails: workflowDetailsMock,
      outputActivityKind: 'step',
      error,
      nonRetryable: false
    } );
    expect( addEventErrorMock ).toHaveBeenCalledOnce();
    expect( addEventEndMock ).not.toHaveBeenCalled();
  } );

  it( 'inherits the cause of the step error as the failure cause', async () => {
    const { ActivityExecutionInterceptor } = await import( './activity.js' );
    const interceptor = new ActivityExecutionInterceptor( { activities: makeActivities(), workflows: makeWorkflows() } );
    const cause = new TypeError( 'socket closed' );
    const next = vi.fn().mockRejectedValue( new Error( 'step failed', { cause } ) );

    const thrown = await interceptor.execute( makeInput(), next ).catch( e => e );

    expect( thrown ).toMatchObject( { message: 'step failed', type: 'Error' } );
    expect( thrown.cause ).toBe( cause );
  } );

  it( 'emits the original activity error even when building the application failure throws', async () => {
    const { ActivityExecutionInterceptor } = await import( './activity.js' );
    const interceptor = new ActivityExecutionInterceptor( { activities: makeActivities(), workflows: makeWorkflows() } );
    const error = new Error();
    const conversionError = new TypeError( 'cannot convert message' );
    error.message = {
      [Symbol.toPrimitive]() {
        throw conversionError;
      }
    };

    await expect( interceptor.execute( makeInput(), vi.fn().mockRejectedValue( error ) ) ).rejects.toBe( conversionError );
    expect( mainEventBusEmitMock ).toHaveBeenCalledWith( BusEventType.ACTIVITY_ERROR, expect.objectContaining( { nonRetryable: false } ) );
    expect( mainEventBusEmitMock.mock.lastCall[1].error ).toBe( error );
  } );

  it( 'marks inherited configured error types as non-retryable', async () => {
    class ValidationError extends Error {}
    class SpecificValidationError extends ValidationError {}
    activityInfoMock.retryPolicy = { nonRetryableErrorTypes: [ 'ValidationError' ] };
    const { ActivityExecutionInterceptor } = await import( './activity.js' );
    const interceptor = new ActivityExecutionInterceptor( { activities: makeActivities(), workflows: makeWorkflows() } );
    const error = new SpecificValidationError( 'invalid input' );
    const next = vi.fn().mockRejectedValue( error );

    const thrown = await interceptor.execute( makeInput(), next ).catch( e => e );

    expect( thrown ).toMatchObject( {
      type: 'SpecificValidationError',
      nonRetryable: true
    } );
    expect( mainEventBusEmitMock ).toHaveBeenCalledWith( BusEventType.ACTIVITY_ERROR, expect.objectContaining( { nonRetryable: true } ) );
  } );

  it( 'reports a wrapped error as non-retryable on attempt one while the same error thrown directly remains retryable', async () => {
    const { ActivityExecutionInterceptor } = await import( './activity.js' );
    const interceptor = new ActivityExecutionInterceptor( { activities: makeActivities(), workflows: makeWorkflows() } );
    const cause = new TypeError( 'provider rejected request' );
    cause.code = 'EAUTH';
    const error = new TransparentFatalError( cause );
    activityInfoMock.retryPolicy = { maximumAttempts: 3 };
    const next = vi.fn().mockRejectedValue( error );

    const thrown = await interceptor.execute( makeInput(), next ).catch( e => e );

    expect( thrown ).toMatchObject( {
      message: 'provider rejected request',
      type: 'TypeError',
      nonRetryable: true,
      cause: undefined,
      details: [ {
        error: {
          name: 'TypeError',
          message: 'provider rejected request',
          code: 'EAUTH'
        }
      } ]
    } );
    expect( addEventErrorMock ).toHaveBeenCalledWith( { id: 'run-1:act-1:1', details: cause, traceInfo: traceInfoMock } );
    expect( mainEventBusEmitMock ).toHaveBeenCalledWith( BusEventType.ACTIVITY_ERROR, {
      activityInfo: activityInfoMock,
      workflowDetails: workflowDetailsMock,
      outputActivityKind: 'step',
      error: cause,
      nonRetryable: true
    } );
    expect( mainEventBusEmitMock.mock.lastCall[1].error ).toBe( cause );

    await expect( interceptor.execute( makeInput(), vi.fn().mockRejectedValue( cause ) ) ).rejects.toMatchObject( { nonRetryable: false } );
    expect( mainEventBusEmitMock ).toHaveBeenLastCalledWith( BusEventType.ACTIVITY_ERROR, expect.objectContaining( { nonRetryable: false } ) );
    expect( mainEventBusEmitMock.mock.lastCall[1].error ).toBe( cause );
  } );

  it( 'matches the outgoing type even when the original error has no matching constructor in its prototype chain', async () => {
    const { ActivityExecutionInterceptor } = await import( './activity.js' );
    const interceptor = new ActivityExecutionInterceptor( { activities: makeActivities(), workflows: makeWorkflows() } );
    const error = Object.assign( new Error( 'step failed' ), { constructor: { name: 'WireType' } } );
    activityInfoMock.retryPolicy = { nonRetryableErrorTypes: [ 'WireType' ] };

    await expect( interceptor.execute( makeInput(), vi.fn().mockRejectedValue( error ) ) )
      .rejects.toMatchObject( { type: 'WireType', nonRetryable: false } );
    expect( mainEventBusEmitMock ).toHaveBeenCalledWith( BusEventType.ACTIVITY_ERROR, expect.objectContaining( { nonRetryable: true } ) );
  } );

  it( 'ignores an anonymous parent with an empty retry policy entry', async () => {
    const { ActivityExecutionInterceptor } = await import( './activity.js' );
    const interceptor = new ActivityExecutionInterceptor( { activities: makeActivities(), workflows: makeWorkflows() } );
    class Transient extends ( [ class extends Error {} ][0] ) {}
    activityInfoMock.retryPolicy = { nonRetryableErrorTypes: [ '' ] };

    await expect( interceptor.execute( makeInput(), vi.fn().mockRejectedValue( new Transient() ) ) )
      .rejects.toMatchObject( { type: 'Transient', nonRetryable: false } );
    expect( mainEventBusEmitMock ).toHaveBeenCalledWith( BusEventType.ACTIVITY_ERROR, expect.objectContaining( { nonRetryable: false } ) );
  } );

  it.each( [
    [ 'application flag', ApplicationFailure.nonRetryable( 'domain failed', 'DomainFailure' ), [], true ],
    [ 'matching application type', ApplicationFailure.retryable( 'domain failed', 'DomainFailure' ), [ 'DomainFailure' ], true ],
    [ 'nonmatching application type', ApplicationFailure.retryable( 'domain failed', 'Other' ), [ 'DomainFailure' ], false ],
    [ 'normalized native type', new ServerFailure( 'server failed', false ), [ 'ServerFailure' ], true ],
    [ 'missing application type', ApplicationFailure.create( { message: 'missing type' } ), [ '' ], true ],
    [ 'empty application type', ApplicationFailure.retryable( 'empty type', '' ), [ '' ], true ],
    [ 'saved application type', Object.assign( ApplicationFailure.retryable( 'domain failed', 'Other' ), {
      failure: { applicationFailureInfo: { type: 'DomainFailure' } }
    } ), [ 'DomainFailure' ], true ],
    [ 'saved retryable flag', Object.assign( ApplicationFailure.nonRetryable( 'domain failed', 'DomainFailure' ), {
      failure: { applicationFailureInfo: { nonRetryable: false, type: 'Other' } }
    } ), [ 'DomainFailure' ], false ],
    [ 'saved non-retryable flag', Object.assign( ApplicationFailure.retryable( 'domain failed', 'DomainFailure' ), {
      failure: { applicationFailureInfo: { nonRetryable: true } }
    } ), [], true ],
    [ 'saved non-application failure', Object.assign( ApplicationFailure.nonRetryable( 'domain failed', 'DomainFailure' ), {
      failure: { serverFailureInfo: { nonRetryable: false } }
    } ), [ 'DomainFailure' ], false ]
  ] )( 'rethrows existing Temporal failures unchanged and reports the retry decision for %s', async ( _, error, types, nonRetryable ) => {
    const { ActivityExecutionInterceptor } = await import( './activity.js' );
    const interceptor = new ActivityExecutionInterceptor( { activities: makeActivities(), workflows: makeWorkflows() } );
    activityInfoMock.retryPolicy = { nonRetryableErrorTypes: types };
    const next = vi.fn().mockRejectedValue( error );

    await expect( interceptor.execute( makeInput(), next ) ).rejects.toBe( error );
    expect( addEventErrorMock ).toHaveBeenCalledWith( { id: 'run-1:act-1:1', details: error, traceInfo: traceInfoMock } );
    expect( mainEventBusEmitMock ).toHaveBeenCalledWith( BusEventType.ACTIVITY_ERROR, {
      activityInfo: activityInfoMock,
      workflowDetails: workflowDetailsMock,
      outputActivityKind: 'step',
      error,
      nonRetryable
    } );
    expect( mainEventBusEmitMock.mock.lastCall[1].error ).toBe( error );
  } );

  it( 'preserves a native rethrow when retry policy metadata cannot be read', async () => {
    const { ActivityExecutionInterceptor } = await import( './activity.js' );
    const interceptor = new ActivityExecutionInterceptor( { activities: makeActivities(), workflows: makeWorkflows() } );
    const error = ApplicationFailure.retryable( 'domain failed', 'DomainFailure' );
    Object.defineProperty( activityInfoMock, 'retryPolicy', {
      configurable: true,
      get() {
        throw new TypeError( 'policy unavailable' );
      }
    } );

    await expect( interceptor.execute( makeInput(), vi.fn().mockRejectedValue( error ) ) ).rejects.toBe( error );
    expect( mainEventBusEmitMock ).toHaveBeenCalledWith( BusEventType.ACTIVITY_ERROR, expect.objectContaining( { nonRetryable: false } ) );
    expect( mainEventBusEmitMock.mock.lastCall[1].error ).toBe( error );
    expect( logWarnMock ).toHaveBeenCalledExactlyOnceWith( 'Could not work out the retry decision', {
      activityType: 'myWorkflow#myStep',
      error: expect.objectContaining( { name: 'TypeError', message: 'policy unavailable' } )
    } );
  } );

  it.each( [
    [ 'cancellation error', new CancelledFailure( 'cancelled' ), 'CANCELLED', [ 'CancelledFailure' ], false ],
    [ 'heartbeat conversion error', ApplicationFailure.nonRetryable( 'heartbeat failed' ), 'HEARTBEAT_DETAILS_CONVERSION_FAILED', [], false ],
    [ 'ordinary application failure after a cancellation request', ApplicationFailure.nonRetryable( 'domain failed' ), 'CANCELLED', [], true ]
  ] )( 'reports the expected retry decision for %s', async ( _, error, reason, types, nonRetryable ) => {
    const { ActivityExecutionInterceptor } = await import( './activity.js' );
    const interceptor = new ActivityExecutionInterceptor( { activities: makeActivities(), workflows: makeWorkflows() } );
    cancellationSignalMock.aborted = true;
    cancellationSignalMock.reason = new CancelledFailure( reason );
    activityInfoMock.retryPolicy = { nonRetryableErrorTypes: types };

    await expect( interceptor.execute( makeInput(), vi.fn().mockRejectedValue( error ) ) ).rejects.toBe( error );
    expect( mainEventBusEmitMock ).toHaveBeenCalledWith( BusEventType.ACTIVITY_ERROR, expect.objectContaining( { nonRetryable } ) );
  } );

  it( 'records async completion handoff as a trace end only', async () => {
    const { ActivityExecutionInterceptor } = await import( './activity.js' );
    const interceptor = new ActivityExecutionInterceptor( { activities: makeActivities(), workflows: makeWorkflows() } );
    const error = new CompleteAsyncError();
    const next = vi.fn().mockRejectedValue( error );

    await expect( interceptor.execute( makeInput(), next ) ).rejects.toBe( error );
    expect( mainEventBusEmitMock ).toHaveBeenCalledWith( BusEventType.ACTIVITY_START, expect.any( Object ) );
    expect( mainEventBusEmitMock ).toHaveBeenCalledTimes( 1 );
    expect( addEventEndMock ).toHaveBeenCalledWith( {
      id: 'run-1:act-1:1',
      details: ActivitySpecialOutput.ASYNC_HANDOFF,
      traceInfo: traceInfoMock
    } );
    expect( addEventErrorMock ).not.toHaveBeenCalled();
  } );

  it( 'sends periodic heartbeats and stops after successful execution', async () => {
    const { ActivityExecutionInterceptor } = await import( './activity.js' );
    const interceptor = new ActivityExecutionInterceptor( {
      activities: makeActivities(), workflows: makeWorkflows(), useHeartbeat: true, heartbeatMs: 50
    } );

    const deferred = { resolve: null };
    const next = vi.fn().mockImplementation( () => new Promise( r => {
      deferred.resolve = r;
    } ) );

    const promise = interceptor.execute( makeInput(), next );

    expect( heartbeatMock ).not.toHaveBeenCalled();

    vi.advanceTimersByTime( 50 );
    expect( heartbeatMock ).toHaveBeenCalledTimes( 1 );

    vi.advanceTimersByTime( 50 );
    expect( heartbeatMock ).toHaveBeenCalledTimes( 2 );

    vi.advanceTimersByTime( 50 );
    expect( heartbeatMock ).toHaveBeenCalledTimes( 3 );

    deferred.resolve( { result: 'done' } );
    await promise;

    heartbeatMock.mockClear();
    vi.advanceTimersByTime( 500 );
    expect( heartbeatMock ).not.toHaveBeenCalled();
  } );

  it( 'clears heartbeat interval after activity fails', async () => {
    const { ActivityExecutionInterceptor } = await import( './activity.js' );
    const interceptor = new ActivityExecutionInterceptor( {
      activities: makeActivities(), workflows: makeWorkflows(), useHeartbeat: true, heartbeatMs: 50
    } );
    const next = vi.fn().mockRejectedValue( new Error( 'boom' ) );

    const promise = interceptor.execute( makeInput(), next );
    vi.advanceTimersByTime( 0 );
    await expect( promise ).rejects.toBeInstanceOf( ApplicationFailure );

    heartbeatMock.mockClear();
    vi.advanceTimersByTime( 500 );
    expect( heartbeatMock ).not.toHaveBeenCalled();
  } );

  it( 'resolves workflow alias in workflowsMap', async () => {
    const { ActivityExecutionInterceptor } = await import( './activity.js' );
    const workflows = [ { name: 'myWorkflow', path: '/workflows/myWorkflow.js', aliases: [ 'myWorkflowOld' ] } ];
    const interceptor = new ActivityExecutionInterceptor( { activities: makeActivities(), workflows } );

    activityInfoMock.workflowType = 'myWorkflowOld';
    const next = vi.fn().mockResolvedValue( { result: 'ok' } );

    const promise = interceptor.execute( makeInput(), next );
    vi.advanceTimersByTime( 0 );
    await promise;

    expect( runWithContextMock ).toHaveBeenCalledWith(
      expect.any( Function ),
      expect.objectContaining( { workflowFilename: '/workflows/myWorkflow.js' } )
    );
  } );

  it( 'does not heartbeat when the heartbeat is disabled', async () => {
    const { ActivityExecutionInterceptor } = await import( './activity.js' );
    const interceptor = new ActivityExecutionInterceptor( {
      activities: makeActivities(), workflows: makeWorkflows(), useHeartbeat: false, heartbeatMs: 50
    } );

    const deferred = { resolve: null };
    const next = vi.fn().mockImplementation( () => new Promise( r => {
      deferred.resolve = r;
    } ) );

    const promise = interceptor.execute( makeInput(), next );

    vi.advanceTimersByTime( 200 );
    expect( heartbeatMock ).not.toHaveBeenCalled();

    deferred.resolve( { result: 'done' } );
    await promise;
  } );
} );

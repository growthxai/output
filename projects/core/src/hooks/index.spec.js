import { describe, it, expect, vi, beforeEach } from 'vitest';
import { BusEventType } from '#consts';

const logErrorMock = vi.hoisted( () => vi.fn() );
const logWarnMock = vi.hoisted( () => vi.fn() );
const createChildLoggerMock = vi.hoisted( () =>
  vi.fn( () => ( { error: logErrorMock, warn: logWarnMock } ) )
);
const serializeErrorMock = vi.hoisted( () => vi.fn( error => ( {
  name: error.name,
  message: error.message,
  stack: error.stack
} ) ) );

const mainOnHandlers = vi.hoisted( () => ( {} ) );
const stepOnHandlers = vi.hoisted( () => ( {} ) );
const mainEventBusMock = vi.hoisted( () => ( {
  on: vi.fn( ( eventType, handler ) => {
    mainOnHandlers[eventType] = handler;
  } )
} ) );
const stepEventBusMock = vi.hoisted( () => ( {
  emit: vi.fn( () => true ),
  on: vi.fn( ( eventType, handler ) => {
    stepOnHandlers[eventType] = handler;
  } )
} ) );
const userOnHandlers = vi.hoisted( () => ( {} ) );
const userEventBusMock = vi.hoisted( () => ( {
  emit: vi.fn( () => true ),
  on: vi.fn( ( eventType, handler ) => {
    userOnHandlers[eventType] = handler;
  } )
} ) );

vi.mock( '#logger', () => ( { createChildLogger: createChildLoggerMock } ) );
vi.mock( '#helpers/error_serializer', () => ( { serializeError: serializeErrorMock } ) );
vi.mock( '#bus', () => ( {
  mainEventBus: mainEventBusMock,
  stepEventBus: stepEventBusMock,
  userEventBus: userEventBusMock
} ) );

import {
  emit,
  on,
  onActivityEnd,
  onActivityError,
  onActivityStart,
  onError,
  onHttpCost,
  onHttpRequest,
  onLLMMetering,
  onLLMRequest,
  onWorkflowEnd,
  onWorkflowError,
  onWorkflowStart
} from './index.js';
import { pendingHooks } from './pending_hooks.js';

const workflowDetails = {
  workflowId: 'wf-1',
  runId: 'run-1',
  workflowType: 'myWorkflow',
  firstExecutionRunId: 'run-1',
  startTime: 1710000000000,
  runStartTime: 1710000000000,
  attempt: 1
};

const activityInfo = {
  activityId: 'act-1',
  activityType: 'wf#step',
  workflowExecution: { workflowId: 'wf-1', runId: 'run-1' },
  workflowType: 'myWorkflow'
};

const eventDate = 1710000001234;

describe( 'hooks/index', () => {
  beforeEach( () => {
    vi.clearAllMocks();
    pendingHooks.clear();
    Object.keys( mainOnHandlers ).forEach( k => {
      delete mainOnHandlers[k];
    } );
    Object.keys( stepOnHandlers ).forEach( k => {
      delete stepOnHandlers[k];
    } );
    Object.keys( userOnHandlers ).forEach( k => {
      delete userOnHandlers[k];
    } );
  } );

  describe( 'onError', () => {
    it( 'registers activity, workflow, and runtime error listeners', () => {
      const handler = vi.fn().mockResolvedValue( undefined );
      onError( handler );

      expect( mainEventBusMock.on ).toHaveBeenCalledWith( BusEventType.ACTIVITY_ERROR, expect.any( Function ) );
      expect( mainEventBusMock.on ).toHaveBeenCalledWith( BusEventType.WORKFLOW_ERROR, expect.any( Function ) );
      expect( mainEventBusMock.on ).toHaveBeenCalledWith( BusEventType.WORKER_ERROR, expect.any( Function ) );
    } );

    it( 'invokes handler with activity-shaped payload, forwarding bus fields', async () => {
      const handler = vi.fn().mockResolvedValue( undefined );
      onError( handler );

      const err = new Error( 'act-fail' );
      await mainOnHandlers[BusEventType.ACTIVITY_ERROR]( {
        eventId: 'evt-act-1',
        eventDate,
        activityInfo,
        workflowDetails,
        outputActivityKind: 'step',
        error: err,
        extra: 'passthrough'
      } );

      expect( handler ).toHaveBeenCalledWith( {
        eventId: 'evt-act-1',
        eventDate,
        source: 'activity',
        activityInfo,
        workflowDetails,
        outputActivityKind: 'step',
        error: err,
        extra: 'passthrough'
      } );
    } );

    it( 'invokes handler with workflow-shaped payload, forwarding bus fields', async () => {
      const handler = vi.fn().mockResolvedValue( undefined );
      onError( handler );

      const err = new Error( 'wf-fail' );
      await mainOnHandlers[BusEventType.WORKFLOW_ERROR]( {
        eventId: 'evt-wf-1',
        eventDate,
        workflowDetails,
        error: err,
        extra: 'passthrough'
      } );

      expect( handler ).toHaveBeenCalledWith( {
        eventId: 'evt-wf-1',
        eventDate,
        source: 'workflow',
        workflowDetails,
        error: err,
        extra: 'passthrough'
      } );
    } );

    it( 'logs and does not rethrow when handler rejects', async () => {
      const handler = vi.fn().mockRejectedValue( new Error( 'boom' ) );
      onError( handler );

      const error = new Error( 'rt' );
      await mainOnHandlers[BusEventType.WORKER_ERROR]( { eventId: 'evt-rt-1', eventDate, error } );

      expect( handler ).toHaveBeenCalledWith( { eventId: 'evt-rt-1', eventDate, source: 'runtime', error } );
      expect( logErrorMock ).toHaveBeenCalledWith( 'onError hook error', {
        error: {
          name: 'Error',
          message: 'boom',
          stack: expect.any( String )
        }
      } );
      expect( serializeErrorMock ).toHaveBeenCalledWith( expect.objectContaining( { message: 'boom' } ) );
    } );
  } );

  it( 'tracks a hook callback until it settles', async () => {
    const deferred = { resolve: null };
    const handlerPromise = new Promise( resolve => {
      deferred.resolve = resolve;
    } );
    const handler = vi.fn( () => handlerPromise );
    onActivityEnd( handler );

    const callbackPromise = mainOnHandlers[BusEventType.ACTIVITY_END]( { activityInfo } );

    expect( pendingHooks.size ).toBe( 1 );

    deferred.resolve();
    await callbackPromise;
    expect( pendingHooks.size ).toBe( 0 );
  } );

  describe( 'workflow lifecycle hooks', () => {
    const cases = [
      [ 'onWorkflowStart', onWorkflowStart, BusEventType.WORKFLOW_START, {} ],
      [ 'onWorkflowEnd', onWorkflowEnd, BusEventType.WORKFLOW_END, {} ],
      [ 'onWorkflowError', onWorkflowError, BusEventType.WORKFLOW_ERROR, { error: new Error( 'workflow failed' ) } ]
    ];

    it.each( cases )( '%s forwards bus fields', async ( _name, registerHook, eventType, extraFields ) => {
      const handler = vi.fn().mockResolvedValue( undefined );
      const payload = {
        eventId: 'evt-workflow-1',
        eventDate,
        workflowDetails,
        extra: 'passthrough',
        ...extraFields
      };
      registerHook( handler );

      expect( mainEventBusMock.on ).toHaveBeenCalledWith( eventType, expect.any( Function ) );
      await mainOnHandlers[eventType]( payload );

      expect( handler ).toHaveBeenCalledWith( payload );
    } );
  } );

  describe( 'activity lifecycle hooks', () => {
    const cases = [
      [ 'onActivityStart', onActivityStart, BusEventType.ACTIVITY_START, undefined ],
      [ 'onActivityEnd', onActivityEnd, BusEventType.ACTIVITY_END ],
      [ 'onActivityError', onActivityError, BusEventType.ACTIVITY_ERROR, { error: new Error( 'activity failed' ) } ]
    ];

    it.each( cases )( '%s forwards internal activity bus fields', async ( _name, registerHook, eventType, extraFields = {} ) => {
      const handler = vi.fn().mockResolvedValue( undefined );
      const payload = {
        eventId: 'evt-activity-1',
        eventDate,
        activityInfo,
        workflowDetails,
        outputActivityKind: 'internal_step',
        extra: 'passthrough',
        ...extraFields
      };
      registerHook( handler );

      expect( mainEventBusMock.on ).toHaveBeenCalledWith( eventType, expect.any( Function ) );
      await mainOnHandlers[eventType]( payload );

      expect( handler ).toHaveBeenCalledWith( payload );
    } );
  } );

  describe( 'activity event hooks', () => {
    const cases = [
      [ 'onHttpRequest', onHttpRequest, BusEventType.HTTP_REQUEST ],
      [ 'onHttpCost', onHttpCost, BusEventType.HTTP_COST ],
      [ 'onLLMRequest', onLLMRequest, BusEventType.LLM_REQUEST ],
      [ 'onLLMMetering', onLLMMetering, BusEventType.LLM_METERING ]
    ];

    it.each( cases )( '%s listens on the step bus and forwards the envelope', async ( _name, registerHook, eventType ) => {
      const handler = vi.fn().mockResolvedValue( undefined );
      const envelope = { eventId: 'evt-step-1', eventDate, activityInfo, workflowDetails, payload: { foo: 'bar' } };
      registerHook( handler );

      expect( stepEventBusMock.on ).toHaveBeenCalledWith( eventType, expect.any( Function ) );
      await stepOnHandlers[eventType]( envelope );

      expect( handler ).toHaveBeenCalledWith( envelope );
    } );

    it.each( cases )( '%s logs handler failures under its own name', async ( name, registerHook, eventType ) => {
      registerHook( vi.fn().mockRejectedValue( new Error( 'boom' ) ) );

      await stepOnHandlers[eventType]( { payload: {} } );

      expect( logErrorMock ).toHaveBeenCalledWith( `${name} hook error`, expect.any( Object ) );
    } );
  } );

  describe( 'on', () => {
    it( 'subscribes custom events to the user event bus only', async () => {
      const handler = vi.fn().mockResolvedValue( undefined );
      on( 'myEvent', handler );

      expect( userEventBusMock.on ).toHaveBeenCalledExactlyOnceWith( 'usr:myEvent', expect.any( Function ) );
      expect( stepEventBusMock.on ).not.toHaveBeenCalled();
      await userOnHandlers['usr:myEvent']( { payload: { source: 'user' } } );

      expect( handler ).toHaveBeenCalledWith( { payload: { source: 'user' } } );
      expect( logWarnMock ).not.toHaveBeenCalled();
    } );

    const deprecatedCases = [
      [ 'http:request', BusEventType.HTTP_REQUEST, 'onHttpRequest', '' ],
      [ 'cost:http:request', BusEventType.HTTP_COST, 'onHttpCost', '' ],
      [ 'llm:generation:metering', BusEventType.LLM_METERING, 'onLLMMetering', '' ],
      [ 'cost:llm:request', BusEventType.LLM_COST_LEGACY, 'onLLMMetering', ' Payload changed.' ]
    ];

    it.each( deprecatedCases )( 'routes deprecated "%s" to the step bus and warns', async ( eventName, eventType, replacement, suffix ) => {
      const handler = vi.fn().mockResolvedValue( undefined );
      on( eventName, handler );

      expect( stepEventBusMock.on ).toHaveBeenCalledExactlyOnceWith( eventType, expect.any( Function ) );
      expect( userEventBusMock.on ).not.toHaveBeenCalled();
      expect( logWarnMock ).toHaveBeenCalledExactlyOnceWith(
        `[DEPRECATED] Hook .on( '${eventName}' ) is deprecated. Use .${replacement}() instead.${suffix}`
      );

      await stepOnHandlers[eventType]( { payload: { foo: 'bar' } } );

      expect( handler ).toHaveBeenCalledWith( { payload: { foo: 'bar' } } );
    } );
  } );

  describe( 'emit', () => {
    it( 'emits payloads on the user event bus', () => {
      const payload = { foo: 1 };

      const emitted = emit( 'myEvent', payload );

      expect( userEventBusMock.emit ).toHaveBeenCalledWith( 'usr:myEvent', payload );
      expect( stepEventBusMock.emit ).not.toHaveBeenCalled();
      expect( emitted ).toBe( true );
    } );
  } );
} );

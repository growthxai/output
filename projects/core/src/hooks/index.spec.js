import { beforeEach, describe, expect, it, vi } from 'vitest';
import { BusEventType } from '#consts';

const logWarnMock = vi.hoisted( () => vi.fn() );
const createChildLoggerMock = vi.hoisted( () => vi.fn( () => ( { warn: logWarnMock } ) ) );
const callHookCbMock = vi.hoisted( () => vi.fn( () => 'hook-call' ) );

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
vi.mock( '#bus', () => ( {
  mainEventBus: mainEventBusMock,
  stepEventBus: stepEventBusMock,
  userEventBus: userEventBusMock
} ) );
vi.mock( './hook_manager.js', () => ( { callHookCb: callHookCbMock } ) );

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

    const sourceCases = [
      [ 'activity', BusEventType.ACTIVITY_ERROR, { activityInfo, workflowDetails, outputActivityKind: 'step', nonRetryable: true } ],
      [ 'workflow', BusEventType.WORKFLOW_ERROR, { workflowDetails } ],
      [ 'runtime', BusEventType.WORKER_ERROR, {} ]
    ];

    it.each( sourceCases )( 'calls the hook with source "%s" and the bus fields', async ( source, eventType, fields ) => {
      const handler = vi.fn();
      const error = new Error( 'failed' );
      onError( handler );

      const result = await mainOnHandlers[eventType]( { eventId: 'evt-err-1', eventDate, error, extra: 'passthrough', ...fields } );

      expect( callHookCbMock ).toHaveBeenCalledExactlyOnceWith(
        handler,
        { source, eventId: 'evt-err-1', eventDate, error, extra: 'passthrough', ...fields },
        'onError'
      );
      expect( result ).toBe( 'hook-call' );
    } );
  } );

  describe( 'workflow lifecycle hooks', () => {
    const cases = [
      [ 'onWorkflowStart', onWorkflowStart, BusEventType.WORKFLOW_START, {} ],
      [ 'onWorkflowEnd', onWorkflowEnd, BusEventType.WORKFLOW_END, {} ],
      [ 'onWorkflowError', onWorkflowError, BusEventType.WORKFLOW_ERROR, { error: new Error( 'workflow failed' ) } ]
    ];

    it.each( cases )( '%s calls the hook with the bus fields', ( name, registerHook, eventType, extraFields ) => {
      const handler = vi.fn();
      const payload = {
        eventId: 'evt-workflow-1',
        eventDate,
        workflowDetails,
        extra: 'passthrough',
        ...extraFields
      };
      registerHook( handler );

      expect( mainEventBusMock.on ).toHaveBeenCalledExactlyOnceWith( eventType, expect.any( Function ) );
      const result = mainOnHandlers[eventType]( payload );

      expect( callHookCbMock ).toHaveBeenCalledExactlyOnceWith( handler, payload, name );
      expect( result ).toBe( 'hook-call' );
    } );
  } );

  describe( 'activity lifecycle hooks', () => {
    const cases = [
      [ 'onActivityStart', onActivityStart, BusEventType.ACTIVITY_START, undefined ],
      [ 'onActivityEnd', onActivityEnd, BusEventType.ACTIVITY_END ],
      [ 'onActivityError', onActivityError, BusEventType.ACTIVITY_ERROR, { error: new Error( 'activity failed' ), nonRetryable: false } ]
    ];

    it.each( cases )( '%s calls the hook with the bus fields', ( name, registerHook, eventType, extraFields = {} ) => {
      const handler = vi.fn();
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

      expect( mainEventBusMock.on ).toHaveBeenCalledExactlyOnceWith( eventType, expect.any( Function ) );
      const result = mainOnHandlers[eventType]( payload );

      expect( callHookCbMock ).toHaveBeenCalledExactlyOnceWith( handler, payload, name );
      expect( result ).toBe( 'hook-call' );
    } );
  } );

  describe( 'activity event hooks', () => {
    const cases = [
      [ 'onHttpRequest', onHttpRequest, BusEventType.HTTP_REQUEST ],
      [ 'onHttpCost', onHttpCost, BusEventType.HTTP_COST ],
      [ 'onLLMRequest', onLLMRequest, BusEventType.LLM_REQUEST ],
      [ 'onLLMMetering', onLLMMetering, BusEventType.LLM_METERING ]
    ];

    it.each( cases )( '%s listens on the step bus and calls the hook with the envelope', ( name, registerHook, eventType ) => {
      const handler = vi.fn();
      const envelope = { eventId: 'evt-step-1', eventDate, activityInfo, workflowDetails, payload: { foo: 'bar' } };
      registerHook( handler );

      expect( stepEventBusMock.on ).toHaveBeenCalledExactlyOnceWith( eventType, expect.any( Function ) );
      expect( mainEventBusMock.on ).not.toHaveBeenCalled();
      const result = stepOnHandlers[eventType]( envelope );

      expect( callHookCbMock ).toHaveBeenCalledExactlyOnceWith( handler, envelope, name );
      expect( result ).toBe( 'hook-call' );
    } );
  } );

  describe( 'on', () => {
    it( 'subscribes custom events to the user event bus only, named after the event', () => {
      const handler = vi.fn();
      const envelope = { payload: { source: 'user' } };
      on( 'myEvent', handler );

      expect( userEventBusMock.on ).toHaveBeenCalledExactlyOnceWith( 'usr:myEvent', expect.any( Function ) );
      expect( stepEventBusMock.on ).not.toHaveBeenCalled();
      const result = userOnHandlers['usr:myEvent']( envelope );

      expect( callHookCbMock ).toHaveBeenCalledExactlyOnceWith( handler, envelope, 'myEvent' );
      expect( result ).toBe( 'hook-call' );
      expect( logWarnMock ).not.toHaveBeenCalled();
    } );

    const deprecatedCases = [
      [ 'http:request', BusEventType.HTTP_REQUEST, 'onHttpRequest', '' ],
      [ 'cost:http:request', BusEventType.HTTP_COST, 'onHttpCost', '' ],
      [ 'llm:generation:metering', BusEventType.LLM_METERING, 'onLLMMetering', '' ],
      [ 'cost:llm:request', BusEventType.LLM_COST_LEGACY, 'onLLMMetering', ' Payload changed.' ]
    ];

    it.each( deprecatedCases )( 'routes deprecated "%s" to the step bus and warns', ( eventName, eventType, replacement, suffix ) => {
      const handler = vi.fn();
      const envelope = { payload: { foo: 'bar' } };
      on( eventName, handler );

      expect( stepEventBusMock.on ).toHaveBeenCalledExactlyOnceWith( eventType, expect.any( Function ) );
      expect( userEventBusMock.on ).not.toHaveBeenCalled();
      expect( logWarnMock ).toHaveBeenCalledExactlyOnceWith(
        `[DEPRECATED] Hook .on( '${eventName}' ) is deprecated. Use .${replacement}() instead.${suffix}`
      );

      const result = stepOnHandlers[eventType]( envelope );

      expect( callHookCbMock ).toHaveBeenCalledExactlyOnceWith( handler, envelope, eventName );
      expect( result ).toBe( 'hook-call' );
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

import { mainEventBus, stepEventBus, userEventBus } from '#bus';
import { BusEventType } from '#consts';
import { serializeError } from '#helpers/error_serializer';
import { createChildLogger } from '#logger';
import { pendingHooks } from './pending_hooks.js';

const log = createChildLogger( 'Hooks' );

/**
 * Invokes a function within a try catch and log the error.
 *
 * @param {Function} fn
 * @param {any} args - Args to invoke the function with
 * @param {string} hookName - hookName to identify this hook function in the logs
 */
const callHookCb = ( fn, args, hookName ) => {
  const promise = Promise.resolve()
    .then( () => fn( args ) )
    .catch( e => log.error( `${hookName} hook error`, { error: serializeError( e ) } ) )
    .finally( () => pendingHooks.delete( promise ) );
  pendingHooks.add( promise );
  return promise;
};

const bindEvent = ( bus, name, hookName ) => cb => bus.on( name, p => callHookCb( cb, p, hookName ) );

// General onError hook
// --------------------------------------
const onError = cb => {
  mainEventBus.on( BusEventType.ACTIVITY_ERROR, async payload =>
    callHookCb( cb, { source: 'activity', ...payload }, 'onError' ) );
  mainEventBus.on( BusEventType.WORKFLOW_ERROR, async payload =>
    callHookCb( cb, { source: 'workflow', ...payload }, 'onError' ) );
  mainEventBus.on( BusEventType.WORKER_ERROR, async payload =>
    callHookCb( cb, { source: 'runtime', ...payload }, 'onError' ) );
};

// Workflow Life-cycle
// --------------------------------------
const onWorkflowStart = bindEvent( mainEventBus, BusEventType.WORKFLOW_START, 'onWorkflowStart' );
const onWorkflowEnd = bindEvent( mainEventBus, BusEventType.WORKFLOW_END, 'onWorkflowEnd' );
const onWorkflowError = bindEvent( mainEventBus, BusEventType.WORKFLOW_ERROR, 'onWorkflowError' );

// Activity Life-cycle
// --------------------------------------
const onActivityStart = bindEvent( mainEventBus, BusEventType.ACTIVITY_START, 'onActivityStart' );
const onActivityEnd = bindEvent( mainEventBus, BusEventType.ACTIVITY_END, 'onActivityEnd' );
const onActivityError = bindEvent( mainEventBus, BusEventType.ACTIVITY_ERROR, 'onActivityError' );

// In Activity Events
// --------------------------------------
const onHttpRequest = bindEvent( stepEventBus, BusEventType.HTTP_REQUEST, 'onHttpRequest' );
const onHttpCost = bindEvent( stepEventBus, BusEventType.HTTP_COST, 'onHttpCost' );
const onLLMRequest = bindEvent( stepEventBus, BusEventType.LLM_REQUEST, 'onLLMRequest' );
const onLLMMetering = bindEvent( stepEventBus, BusEventType.LLM_METERING, 'onLLMMetering' );

// Generic Events
// --------------------------------------

// Print the message to announce the deprecation of a string .on() event in favor of a named event .onX()
const printDeprecationNote = ( old, neW, breaking = false ) =>
  log.warn( `[DEPRECATED] Hook .on( '${old}' ) is deprecated. Use .${neW}() instead.${breaking ? ' Payload changed.' : ''}` );

/** Listen to both sdk and custom events */
const on = ( eventName, cb ) => {
  // @DEPRECATED, The old string named events are being phased out
  if ( eventName === 'http:request' ) {
    printDeprecationNote( 'http:request', 'onHttpRequest' );
    stepEventBus.on( BusEventType.HTTP_REQUEST, payload => callHookCb( cb, payload, eventName ) );
  } else if ( eventName === 'cost:http:request' ) {
    printDeprecationNote( 'cost:http:request', 'onHttpCost' );
    stepEventBus.on( BusEventType.HTTP_COST, payload => callHookCb( cb, payload, eventName ) );
  } else if ( eventName === 'llm:generation:metering' ) {
    printDeprecationNote( 'llm:generation:metering', 'onLLMMetering' );
    stepEventBus.on( BusEventType.LLM_METERING, payload => callHookCb( cb, payload, eventName ) );
  } else if ( eventName === 'cost:llm:request' ) {
    printDeprecationNote( 'cost:llm:request', 'onLLMMetering', true );
    stepEventBus.on( BusEventType.LLM_COST_LEGACY, payload => callHookCb( cb, payload, eventName ) );
  } else {
    userEventBus.on( `usr:${eventName}`, payload => callHookCb( cb, payload, eventName ) );
  }
};

/**
 * Emits a custom event.
 * `payload` may be a value or a factory `() => value`; the factory runs only when someone is listening.
 * @param {string} eventName
 * @param {unknown | function(): unknown} [payload]
 */
const emit = ( eventName, payload ) => userEventBus.emit( `usr:${eventName}`, payload );

export {
  emit,
  on,
  onActivityEnd,
  onActivityError,
  onActivityStart,
  onError,
  onWorkflowEnd,
  onWorkflowError,
  onWorkflowStart,
  onHttpRequest,
  onHttpCost,
  onLLMRequest,
  onLLMMetering
};

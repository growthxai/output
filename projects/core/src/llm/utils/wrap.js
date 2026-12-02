import { extractSources } from './sources.js';
import { serializeImagesFromResponse } from './image.js';
import { serializeImageResponse, serializeTextResponse } from './response_serializer.js';
import { addEventActionWithContext, EventAction } from '#tracing';
import { mapAiError } from './error_handler.js';
import { isPromise } from 'node:util/types';
import { FatalError } from '#errors';
import { Logger } from '#runtime_logger';
import { Metering } from './metering.js';
import { randomBytes } from 'node:crypto';
import { stepEventBus } from '#bus';
import { BusEventType } from '#consts';
import { serializeError } from '#helpers/error_serializer';
import { clone } from '#helpers/object';

/** Creates a proxy of the AI SDK response and attach virtual getters to it based on an object map */
const createResponseProxy = ( { response, properties } ) => new Proxy( response, {
  get( target, prop, receiver ) {
    return Object.hasOwn( properties, prop ) ? properties[prop] : Reflect.get( target, prop, receiver );
  }
} );

/** Generate a trace id, starts the tracing and return the id */
const startTrace = ( { name, prompt } ) => {
  const traceId = `${name}-${Date.now()}-${randomBytes( 4 ).toString( 'hex' )}`;
  addEventActionWithContext( EventAction.START, { kind: 'llm', id: traceId, name, details: { prompt } } );
  return traceId;
};

/** Handle AI SDK errors: map them, add an error trace entry and return the new error */
const handleAiSdkError = ( { traceId, error: originalError } ) => {
  const error = mapAiError( originalError );
  addEventActionWithContext( EventAction.ERROR, { id: traceId, details: error } );
  return error;
};

/**
 * Handle a failure of our own response handling: wrap it, add an error trace entry and return it.
 * Fatal on purpose - such a failure is deterministic, so a retry pays for the model call again and
 * fails the same way.
 */
const handleResponseError = ( { traceId, error: cause } ) => {
  const error = new FatalError( 'AI SDK response handling failed.', { cause } );
  addEventActionWithContext( EventAction.ERROR, { id: traceId, details: error } );
  return error;
};

const emitSuccessEvent = ( { callId, operation, prompt, response, startedAt, attributes } ) => {
  stepEventBus.emit( BusEventType.LLM_REQUEST, () => ( {
    callId,
    operation,
    prompt: clone( prompt ),
    response: ( operation === 'generateImage' ? serializeImageResponse : serializeTextResponse )( response ),
    outcome: 'success',
    attributes,
    durationMs: Date.now() - startedAt
  } ) );
};

const emitErrorEvent = ( { callId, operation, prompt, error, startedAt, attributes } ) => {
  stepEventBus.emit( BusEventType.LLM_REQUEST, () => ( {
    callId,
    operation,
    prompt: clone( prompt ),
    error: serializeError( error ),
    outcome: 'error',
    attributes,
    durationMs: Date.now() - startedAt
  } ) );
};

/** Invokes an async function, wrapped in a try/catch, return { result, error } */
const inlineTryAsync = async fn => {
  try {
    return { result: await fn(), error: null };
  } catch ( error ) {
    return { result: null, error };
  }
};

/**
 * Runs a completing AI SDK text call (`generateText`, `generateTextWithStreaming`,
 * `Agent.generate`, `Agent.generateWithStreaming`): starts the LLM trace, runs `fn`, ends the trace
 * and returns the response proxied with `result` (`text`), `cost` and merged `sources`.
 *
 * `fn` receives `onStepEndHook` to wire into the SDK `onStepEnd`, so the usage of every completed
 * step is collected as the call progresses and still lands when `fn` throws after the model ran.
 * The response `fn` returns is billed directly, and its aggregate usage takes precedence over the
 * collected steps. Trace output keeps raw `response.usage`; normalized usage and cost are trace
 * attributes.
 *
 * Reading the billed response is guarded: a throw from `fn` is mapped as an SDK error, while a
 * failure of our own handling becomes a `FatalError` recorded on the trace. The proxy is built
 * before the trace ends, so a call that fails there never leaves an `end` entry next to an `error`.
 *
 * @param {object} args
 * @param {string} args.name - Trace event name
 * @param {object} args.prompt - Loaded prompt (`config.provider` / `config.model` used for cost)
 * @param {Record<string, string>} [args.toolIdsByName] - Provider tool ids keyed by configured name
 * @param {( wiring: { onStepEndHook: Function } ) => Promise<object>} args.fn - AI SDK call; wire
 *   `onStepEndHook` into the call `onStepEnd` and return the SDK response
 * @returns {Promise<object>} Proxied SDK response
 */
export const wrapTextGeneration = async ( { name, prompt, toolIdsByName, fn } ) => {
  const traceId = startTrace( { name, prompt } );

  const metering = new Metering( { traceId, prompt, toolIdsByName } );

  const onStepEndHook = metering.recordStep;

  const startedAt = Date.now();
  const { result: response, error } = await inlineTryAsync( () => fn( { onStepEndHook } ) );

  const attributes = metering.bill( response );

  if ( error ) {
    emitErrorEvent( { callId: traceId, operation: name, prompt, error, startedAt, attributes } );
    throw handleAiSdkError( { traceId, error } );
  }

  try {
    const { text: result, finalStep, usage } = response;
    const providerMetadata = finalStep?.providerMetadata;
    const sources = extractSources( response );

    // Create proxy first, as this could theoretically fail
    const responseProxy = createResponseProxy( { response, properties: { cost: metering.attributes.cost, sources, result } } );
    addEventActionWithContext( EventAction.END, { id: traceId, details: { result, usage, providerMetadata, sources } } );
    emitSuccessEvent( { callId: traceId, operation: name, prompt, response, startedAt, attributes } );

    return responseProxy;
  } catch ( error ) {
    emitErrorEvent( { callId: traceId, operation: name, prompt, error, startedAt, attributes } );
    throw handleResponseError( { traceId, error } );
  }
};

/**
 * Runs `generateImage`: starts the LLM trace, meters the returned usage, ends the trace and returns
 * the response proxied with `result` (the first `image`) and `cost`.
 *
 * Image calls expose no step lifecycle, so usage is read from the response. With no
 * step loop and no output parsing, a throw from `fn` happens before any usage exists, so it is
 * mapped and recorded without metering. Reading the billed response is guarded the same way
 * `wrapTextGeneration` guards it: a failure there is a `FatalError` recorded after billing.
 *
 * @param {object} args
 * @param {string} args.name - Trace event name
 * @param {object} args.prompt - Loaded prompt (`config.provider` / `config.model` used for cost)
 * @param {() => Promise<object>} args.fn - AI SDK call; must return the SDK response
 * @returns {Promise<object>} Proxied SDK response
 */
export const wrapImageGeneration = async ( { name, prompt, fn } ) => {
  const traceId = startTrace( { name, prompt } );

  const metering = new Metering( { traceId, prompt } );

  const startedAt = Date.now();
  const { result: response, error } = await inlineTryAsync( fn );

  if ( error ) {
    emitErrorEvent( { callId: traceId, operation: name, prompt, error, startedAt } );
    throw handleAiSdkError( { traceId, error } );
  }

  const attributes = metering.bill( response );

  try {
    const { usage, image: result, providerMetadata } = response;
    const serializeImages = serializeImagesFromResponse( response );

    // Create proxy first, as this could theoretically fail
    const responseProxy = createResponseProxy( { response, properties: { cost: metering.attributes.cost, result } } );

    addEventActionWithContext( EventAction.END, { id: traceId, details: { result: serializeImages, usage, providerMetadata } } );

    emitSuccessEvent( { callId: traceId, operation: name, prompt, response, startedAt, attributes } );

    return responseProxy;
  } catch ( error ) {
    emitErrorEvent( { callId: traceId, operation: name, prompt, error, startedAt, attributes } );
    throw handleResponseError( { traceId, error } );
  }
};

/** Awaits a consumer callback, logging and swallowing its failures: the hooks are fire and forget */
const fireCallback = async ( cb, args, cbName ) => {
  if ( typeof cb === 'function' ) {
    try {
      await cb( ...args );
    } catch ( e ) {
      Logger.error( `Stream ${cbName}() callback failed`, { namespace: 'LLM', error: e?.message || String( e ) } );
    }
  }
};

/**
 * Starts an LLM trace around a live AI SDK stream (`streamText`, `Agent.stream`).
 *
 * `fn` receives `onEndHook(response, callback)` and `onErrorHook(event, callback)` to wire into the
 * SDK `onEnd` / `onError`, plus `onStepEndHook` and `onAbortHook` for `onStepEnd` / `onAbort`. Both
 * terminal hooks bill, end or record the trace, then invoke `callback`; a `callback` that is not a
 * function is skipped, and callback failures are logged, never rethrown.
 *
 * Neither hook throws, because the SDK invokes them through `notify`, which swallows callback
 * failures and discards their return: a failure while reading the response would vanish, so it is
 * logged and recorded as a trace error here instead. An `onError`
 * event carrying no `Error` is normalized to `Streaming failed.` with the original value as `cause`,
 * so the trace always closes and the consumer callback always runs.
 *
 * Metering is fed by `onStepEndHook`, which collects step usage so the tokens survive the exits
 * that report no response: `NoOutputGeneratedError` skips `onEnd`, and an abort fires neither
 * terminal hook. `onAbortHook` bills that case, and the SDK awaits it before enqueueing the abort
 * part, so billing from there always lands before the consumer observes the cancellation.
 *
 * A throw or rejected Promise from `fn` (stream creation / Agent setup) is mapped and recorded on
 * the trace; a non-Promise return (the `streamText` stream) is returned as is, with a rejection of
 * its `output` promise recorded without being swallowed from the consumer. An abort on
 * `abortSignal` records its reason as a trace error, and the listener is removed when the stream
 * ends, reports an error, or fails during setup. An abort the SDK raises on its own timeout leaves
 * `abortSignal` untouched, so `onAbort` records that one instead.
 *
 * @param {object} args
 * @param {string} args.name - Trace event name
 * @param {object} args.prompt - Loaded prompt (`config.provider` / `config.model` used for cost)
 * @param {Record<string, string>} [args.toolIdsByName] - Provider tool ids keyed by configured name
 * @param {AbortSignal} [args.abortSignal] - Optional signal used to trace stream cancellation
 * @param {( wiring: { onEndHook: Function, onErrorHook: Function, onStepEndHook: Function,
 *   onAbortHook: Function } ) => object | Promise<object>} args.fn - Wire the hooks into the call
 *   and return the SDK stream, or a Promise of that stream (`Agent.stream`)
 * @returns {object | Promise<object>} Value returned by `fn`; a rejected Promise is remapped
 */
export const wrapStream = ( { name, prompt, toolIdsByName, abortSignal, fn } ) => {
  const traceId = startTrace( { name, prompt } );
  const metering = new Metering( { traceId, prompt, toolIdsByName } );

  const state = {
    startedAt: Date.now(),
    attributes: null,
    requestEventEmitted: false
  };

  const emitRequestEventOnce = ( { error, response } ) => {
    if ( !state.requestEventEmitted ) {
      state.requestEventEmitted = true;
      const { startedAt, attributes } = state;
      if ( error ) {
        emitErrorEvent( { callId: traceId, operation: name, prompt, error, startedAt, attributes } );
      } else {
        emitSuccessEvent( { callId: traceId, operation: name, prompt, response, startedAt, attributes } );
      }
    }
  };

  const handleAbort = () => {
    const error = abortSignal?.reason instanceof Error ? abortSignal.reason : new Error( 'Streaming aborted.', { cause: abortSignal?.reason } );
    handleAiSdkError( { traceId, error } );
    emitRequestEventOnce( { error } );
  };

  if ( abortSignal ) {
    if ( abortSignal.aborted ) {
      handleAbort();
    } else {
      abortSignal.addEventListener( 'abort', handleAbort, { once: true } );
    }
  }
  const removeAbortListener = () => abortSignal?.removeEventListener( 'abort', handleAbort );

  const onStepEndHook = metering.recordStep;

  const onAbortHook = () => {
    removeAbortListener();

    state.attributes = metering.bill();
    // abortion was caused by timeout and not signal
    if ( !abortSignal?.aborted ) {
      const error = new Error( 'Streaming timed out.' );
      handleAiSdkError( { traceId, error } );
      emitRequestEventOnce( { error } );
    }
  };

  const onEndHook = ( response, callback ) => {
    removeAbortListener();

    state.attributes = metering.bill( response );

    try {
      const { text: result, finalStep, usage } = response;
      const providerMetadata = finalStep?.providerMetadata;
      const sources = extractSources( response );

      const proxyResponse = createResponseProxy( { response, properties: { cost: metering.attributes.cost, sources, result } } );
      addEventActionWithContext( EventAction.END, { id: traceId, details: { result, usage, providerMetadata, sources } } );

      emitRequestEventOnce( { response } );

      fireCallback( callback, [ proxyResponse ], 'onEnd' );
    } catch ( error ) {
      Logger.error( 'AI SDK response handling failed', { namespace: 'LLM', error: error?.message || String( error ) } );
      handleResponseError( { traceId, error } );
      emitRequestEventOnce( { error } );
    }
  };

  const onErrorHook = ( event, callback ) => {
    removeAbortListener();
    state.attributes = metering.bill();

    const error = event?.error instanceof Error ? event.error : new Error( 'Streaming failed.', { cause: event?.error } );
    const mappedError = handleAiSdkError( { traceId, error } );
    emitRequestEventOnce( { error } );
    fireCallback( callback, [ mappedError ], 'onError' );
  };

  const handleStreamError = error => {
    removeAbortListener();
    emitRequestEventOnce( { error } );
    return handleAiSdkError( { traceId, error } );
  };

  const addStreamOutputErrorHandler = stream => {
    stream.output?.catch( error => {
      emitRequestEventOnce( { error } );
      return handleAiSdkError( { traceId, error } );
    } );
    return stream;
  };

  const createStream = () => {
    try {
      return fn( { onEndHook, onErrorHook, onStepEndHook, onAbortHook } );
    } catch ( error ) {
      throw handleStreamError( error );
    }
  };

  const stream = createStream();

  /** Streams can be a promise or not, for both cases add the handler to catch .output errors, and if it is a promise add a .catch handler to observe errors there as well */
  return isPromise( stream ) ?
    stream.then( addStreamOutputErrorHandler ).catch( e => {
      throw handleStreamError( e );
    } ) :
    addStreamOutputErrorHandler( stream );
};

import { createChildLogger } from '#logger';
import { serializeError } from '#helpers/error_serializer';
import { context, diag, DiagLogLevel, propagation, trace } from '@opentelemetry/api';
import { AsyncLocalStorageContextManager } from '@opentelemetry/context-async-hooks';
import { W3CTraceContextPropagator } from '@opentelemetry/core';
import { OTLPTraceExporter } from '@opentelemetry/exporter-trace-otlp-proto';
import { defaultResource, detectResources, envDetector } from '@opentelemetry/resources';
import { BasicTracerProvider, BatchSpanProcessor } from '@opentelemetry/sdk-trace-base';
import * as temporalOtelInterceptors from '@temporalio/interceptors-opentelemetry-v2';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { setTimeout as delay } from 'node:timers/promises';
import { InstrumentationInterface } from './interface.js';

const {
  makeWorkflowExporter,
  OpenTelemetryActivityInboundInterceptor,
  OpenTelemetryActivityOutboundInterceptor
} = temporalOtelInterceptors;

const log = createChildLogger( 'OTEL' );

const serializeLogObject = args => ( { args: args.map( v => v instanceof Error ? serializeError( v ) : v ) } );

/**
 * Checks the tracer provider is the one Temporal's activity interceptors see, through the @opentelemetry/api copy they resolve.
 * A copy with a newer minor version can't read a global registered by an older one, and falls back to a no-op provider.
 *
 * @param {import('@opentelemetry/api').TracerProvider} provider
 * @returns {boolean}
 */
const isProviderVisibleToTemporal = provider => {
  const temporalRequire = createRequire( import.meta.resolve( '@temporalio/interceptors-opentelemetry-v2' ) );
  return temporalRequire( '@opentelemetry/api' ).trace.getTracerProvider().getDelegate() === provider;
};

/**
 * Creates the instrumentation that exports Temporal's workflow and activity spans to the OTLP endpoint: Temporal's interceptors, which create the spans, the sink that sends the workflow spans out of the sandbox, and the flush of the spans still queued.
 *
 * Activities run on the main thread, so this registers the global tracer provider, context manager and propagator they need.
 * Call it before loading user code, so a provider registered there is refused instead of ours. Refusals in either direction,
 * and other OpenTelemetry diagnostics such as export failures, are forwarded to the worker logs.
 * The packages are imported here, so workers without OpenTelemetry never load them.
 * The exporter, the span processor and the resource read the standard OTEL_* variables, such as the endpoint, headers and service name.
 *
 * @returns {InstrumentationInterface}
 */
export const createOtelInterface = () => {
  diag.setLogger( {
    error: ( message, ...args ) => log.error( message, serializeLogObject( args ) ),
    warn: ( message, ...args ) => log.warn( message, serializeLogObject( args ) )
  }, DiagLogLevel.WARN );

  const spanProcessor = new BatchSpanProcessor( new OTLPTraceExporter() );
  const resource = defaultResource().merge( detectResources( { detectors: [ envDetector ] } ) );
  const provider = new BasicTracerProvider( { resource, spanProcessors: [ spanProcessor ] } );

  const isProviderRegistered = trace.setGlobalTracerProvider( provider );
  context.setGlobalContextManager( new AsyncLocalStorageContextManager().enable() );
  propagation.setGlobalPropagator( new W3CTraceContextPropagator() );

  if ( !isProviderRegistered ) {
    log.warn( 'Another tracer provider was registered first, activity spans go to it, workflow spans to the OTLP exporter' );
  } else if ( !isProviderVisibleToTemporal( provider ) ) {
    log.warn( 'Temporal uses another @opentelemetry/api copy, which cannot see the tracer provider, so activity spans are dropped' );
  }

  const result = new InstrumentationInterface();

  result.sinks = { exporter: makeWorkflowExporter( spanProcessor, resource ) };
  result.interceptors.activity = [
    ctx => ( {
      inbound: new OpenTelemetryActivityInboundInterceptor( ctx ),
      outbound: new OpenTelemetryActivityOutboundInterceptor( ctx )
    } )
  ];
  result.interceptors.workflow = [ fileURLToPath(
    import.meta.resolve( '@temporalio/interceptors-opentelemetry-v2/lib/workflow-interceptors.js' )
  ) ];
  result.flush = async timeoutMs => Promise.race( [
    spanProcessor.forceFlush().then( _ => true ),
    delay( timeoutMs, false, { ref: false } )
  ] ).then( flushed => {
    if ( !flushed ) {
      log.warn( 'Flush timeout exceeded' );
    }
  } ).catch( error => {
    log.warn( 'Flush failed', { error: serializeError( error ) } );
  } );

  return result;
};

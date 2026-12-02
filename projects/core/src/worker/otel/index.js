import { loadVars } from '../config_provider.js';
import { InstrumentationInterface } from './interface.js';
import { createChildLogger } from '#logger';

const state = { otel: new InstrumentationInterface() };

const log = createChildLogger( 'OTEL' );

/**
 * Creates the OpenTelemetry instrumentation when OUTPUT_OTEL_ENABLED is on, otherwise keeps the blank one.
 * Call it before loading user code, so Output's tracer provider is registered first.
 *
 * @returns {Promise<void>}
 */
export const setupInstrumentation = async () => {
  const { otelEnabled } = loadVars( 'otelEnabled' );
  if ( otelEnabled ) {
    const { createOtelInterface } = await import( './setup.js' );
    state.otel = createOtelInterface();
  } else {
    log.info( 'OTEL disabled' );
  }
};

/**
 * Returns the current instrumentation, the blank one until `setupInstrumentation` enables OpenTelemetry.
 *
 * @returns {InstrumentationInterface}
 */
export const getInstrumentation = () => state.otel;

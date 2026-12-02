import { serializeError } from '#helpers/error_serializer';
import { createChildLogger } from '#logger';
import { flushPendingHooks } from '#hooks/pending_hooks';
import { safeLoadVars } from './config_provider.js';
import { flushTemporalLogs } from './temporal_logger.js';
import { getInstrumentation } from './otel/index.js';

const log = createChildLogger( 'Worker Shutdown' );

/**
 * Invokes a shutdown function with logs + timer
 * Must invoke around a try/catch and await, since this handles both throws and rejections
 */
const invokeShutdown = async ( fn, name, startedAt = Date.now() ) => {
  log.info( `Stopping ${name}...` );
  const getElapsed = () => Date.now() - startedAt;
  try {
    await fn();
    log.info( `${name} stopped`, { elapsedMs: getElapsed() } );
  } catch ( error ) {
    log.warn( `${name} failed to stop`, {
      error: serializeError( error ),
      elapsedMs: getElapsed()
    } );
  }
};

/**
 * Gracefully shuts every running service down, in order.
 * A service that fails to stop never interrupts the sequence
 */
export const shutdownServices = async services => {
  if ( services.workerRunner?.running ) {
    await invokeShutdown( () => services.workerRunner.stop(), 'Worker' );
  }
  if ( services.connectionMonitor?.running ) {
    await invokeShutdown( () => services.connectionMonitor.stop(), 'Connection Monitor' );
  }
  if ( services.catalogPublisher?.running ) {
    await invokeShutdown( () => services.catalogPublisher.stop(), 'Catalog Publisher' );
  }
  if ( services.llmPricingRetriever?.running ) {
    await invokeShutdown( () => services.llmPricingRetriever.stop(), 'LLM Pricing Retriever' );
  }
  if ( !services.connection ) {
    return;
  }
  // Temporal only releases a worker's hold on the connection when its run ends, closing it before then throws
  if ( services.workerRunner && !services.workerRunner.hasStarted ) {
    log.warn( 'Temporal Connection stop skipped: Worker never started, so it still holds the connection, which closes when the process exits' );
    return;
  }
  await invokeShutdown( () => services.connection.close(), 'Temporal Connection' );
};

/**
 * Flushes what is still buffered before the process exits: the Temporal logs, then the pending hook callbacks and the OpenTelemetry spans in parallel, each within its own timeout.
 * Never throws, and falls back to the default timeouts when their env vars are invalid.
 *
 * @returns {Promise<void>}
 */
export const flushData = async () => {
  log.info( 'Flushing data...' );

  // flush any logs that were not printed by Temporal yet, this is sync and fast
  flushTemporalLogs();

  // flush user hooks with a timeout and also OTEL spans
  await Promise.all( [
    flushPendingHooks( safeLoadVars( 'hookFlushTimeoutMs' ).hookFlushTimeoutMs ),
    getInstrumentation().flush( safeLoadVars( 'otelFlushTimeoutMs' ).otelFlushTimeoutMs )
  ] );
};

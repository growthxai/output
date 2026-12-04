import { loadActivities } from './loader/activities.js';
import { loadWorkflows } from './loader/workflows.js';
import { loadHooks } from './loader/hooks.js';
import { createCatalog, hashCatalog } from './catalog_workflow/index.js';
import { CatalogPublisher } from './catalog_workflow/catalog_publisher.js';
import { init as initTracing } from '#tracing';
import { bundleWorkflows } from './bundle.js';
import { createChildLogger } from '#logger';
import { setupInterruptionHandler, KillSignError } from './interruption.js';
import { mainEventBus } from '#bus';
import { BusEventType } from '#consts';
import { setupTelemetry, logIsolateSizing } from './telemetry.js';
import { TemporalConnectionMonitor } from './connection_monitor.js';
import { bindGlobalFunctions } from './global_functions.js';
import { setupClientConfig } from '#temporal/client';
import { serializeError } from '#helpers/error_serializer';
import { setupTemporalLogger } from './temporal_logger.js';
import { WorkerRunner } from './worker_runner.js';
import { shutdownServices, flushData } from './shutdown.js';
import { init as initCredentials } from '#credentials/init';
import { createWorker } from './worker_initializer.js';
import { LLMPricingRetriever } from '../llm/pricing/job.js';
import { parseInvocationArgs } from './parse_invocation_args.js';
import { createConnection } from './create_connection.js';
import { loadAllVars, loadVars, safeLoadVars } from './config_provider.js';
import { setupInstrumentation } from './otel/index.js';

import packageJson from '../../package.json' with { type: 'json' };
import './log_hooks.js';

const log = createChildLogger( 'Worker' );

const services = {
  catalogPublisher: null,
  connection: null,
  connectionMonitor: null,
  llmPricingRetriever: null,
  workerRunner: null
};

const { callerDir, buildOnly } = parseInvocationArgs();

const abortController = new AbortController();
const { signal } = abortController;

setupInterruptionHandler( abortController );

/** Run a given function or abort code if global signal was aborted */
const run = cb => signal.throwIfAborted() ?? cb();

const execute = async () => {
  log.info( `Output v${packageJson.version} - Starting worker...` );

  log.info( 'Setting up Temporal Logger...' );
  run( setupTemporalLogger );

  log.info( 'Binding globals...' );
  run( bindGlobalFunctions );

  if ( !buildOnly ) {
    log.info( 'Validating environment variables...' );
    run( loadAllVars );

    log.info( 'Setting up OTEL...' );
    await run( setupInstrumentation );
  }

  log.info( 'Loading hooks...', { callerDir } );
  await run( () => loadHooks( callerDir ) );

  log.info( 'Loading workflows...', { callerDir } );
  const { workflows, entrypoint, options: workflowOptions } = await run( () => loadWorkflows( callerDir ) );

  log.info( 'Loading activities...', { callerDir } );
  const { activities, options: activityOptions } = await run( () => loadActivities( callerDir, workflows ) );

  log.info( 'Bundling workflows...' );
  const workflowBundle = await run( () => bundleWorkflows( { entrypoint, activityOptions, workflowOptions } ) );

  log.info( 'Creating workflows catalog...' );
  const catalog = run( () => createCatalog( { workflows, activities } ) );

  log.info( 'Computing catalog hash...' );
  const catalogHash = run( () => hashCatalog( { catalog, version: packageJson.version } ) );

  if ( buildOnly ) {
    return;
  }

  log.info( 'Initializing credentials...' );
  run( initCredentials );

  log.info( 'Initializing tracing...' );
  await run( initTracing );

  log.info( 'Connecting Temporal...' );
  const connection = await run( () => createConnection() );
  services.connection = connection;

  log.info( 'Setting up temporal endpoint...' );
  run( () => setupClientConfig( { connection, namespace: loadVars( 'temporalNamespace' ).temporalNamespace } ) );

  log.info( 'Creating connection monitor...' );
  services.connectionMonitor = run( () => new TemporalConnectionMonitor( { connection, signal } ) );

  // Created before the catalog is published so a failure here does not replace it, but it only polls once running
  log.info( 'Creating Temporal worker...' );
  const worker = await run( () => createWorker( { connection, workflowBundle, activities, workflows } ) );

  log.info( 'Creating worker runner...' );
  services.workerRunner = new WorkerRunner( { worker, signal } );

  run( () => logIsolateSizing( { worker } ) );

  log.info( 'Setting up telemetry...' );
  run( () => setupTelemetry( { worker } ) );

  log.info( 'Publishing catalog workflow...' );
  await run( () => {
    services.catalogPublisher = new CatalogPublisher( { connection, catalog, catalogHash, signal } );
    return services.catalogPublisher.start();
  } );

  log.info( 'Starting LLM pricing retriever...' );
  run( () => {
    services.llmPricingRetriever = new LLMPricingRetriever( { signal } );
    services.llmPricingRetriever.start();
  } );

  /**
   * Runs the worker and connection monitor together
   * They will stop only upon receiving a wired kill signal (eg SIGINT), which resolves the promise
   */
  log.info( 'Running worker...' );
  await run( () => Promise.race( [
    services.workerRunner.start(),
    services.connectionMonitor.start()
  ] ) );

  signal.throwIfAborted();
  log.info( 'Worker terminated' );
};

execute()
  .catch( async error => abortController.abort( error ) )
  .finally( async () => {
    const shutdownTimers = safeLoadVars(
      'workerShutdownForceTimeMs',
      'workerShutdownGraceTimeMs',
      'hookFlushTimeoutMs',
      'otelFlushTimeoutMs'
    );

    log.info( 'Shutting down', shutdownTimers );

    const shutdownStartedAt = Date.now();
    await shutdownServices( services );

    const hasError = signal.aborted && !( signal.reason instanceof KillSignError );
    if ( hasError ) {
      if ( buildOnly ) {
        log.error( 'Build error', { error: serializeError( signal.reason ) } );
      } else {
        log.error( 'Worker error', { error: serializeError( signal.reason ) } );
        mainEventBus.emit( BusEventType.WORKER_ERROR, { error: signal.reason } );
      }
    }

    await flushData();

    setTimeout( () => {
      const exitCode = hasError ? 1 : 0;
      log.info( 'Bye', {
        exitCode,
        shutdownDurationMs: Date.now() - shutdownStartedAt
      } );
      process.exit( exitCode );
    } );
  } );

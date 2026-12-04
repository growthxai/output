import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BusEventType } from '#consts';

const {
  bindGlobalFunctionsMock,
  bundleWorkflowsMock,
  catalogPublisherInstance,
  configValues,
  connectionMonitorInstance,
  createCatalogMock,
  createConnectionMock,
  createWorkerMock,
  flushDataMock,
  hashCatalogMock,
  interruption,
  llmPricingRetrieverInstance,
  loadActivitiesMock,
  loadHooksMock,
  loadWorkflowsMock,
  logIsolateSizingMock,
  mainEventBusMock,
  mockConnection,
  mockLog,
  mockWorker,
  promises,
  resetPromises,
  serializeErrorMock,
  setupClientConfigMock,
  setupInstrumentationMock,
  setupInterruptionHandlerMock,
  setupTelemetryMock,
  setupTemporalLoggerMock,
  shutdownServicesMock,
  workerRunnerInstance,
  workflowBundle
} = vi.hoisted( () => {
  const createDeferred = () => {
    const state = {};
    state.promise = new Promise( ( resolve, reject ) => {
      state.resolve = resolve;
      state.reject = reject;
    } );
    return state;
  };

  const promises = {};
  const resetPromises = () => {
    promises.workerRunner = createDeferred();
    promises.connectionMonitor = createDeferred();
  };
  resetPromises();

  const configValues = {
    temporalNamespace: 'test-namespace',
    hookFlushTimeoutMs: 5000,
    otelFlushTimeoutMs: 5000,
    workerShutdownForceTimeMs: 20_000,
    workerShutdownGraceTimeMs: 15_000
  };

  /**
   * The real runner only settles once the worker finished draining, which is triggered by stop().
   * Aborting alone leaves it running, so the shutdown sequence is the one awaiting the drain.
   */
  const workerRunnerInstance = {
    running: false,
    options: null,
    start: vi.fn( () => {
      workerRunnerInstance.running = true;
      return promises.workerRunner.promise.finally( () => {
        workerRunnerInstance.running = false;
      } );
    } ),
    stop: vi.fn( () => {
      promises.workerRunner.resolve();
      return promises.workerRunner.promise.catch( () => {} );
    } )
  };

  /** The real monitor exits its loop as soon as the signal aborts, so it settles on its own. */
  const connectionMonitorInstance = {
    running: false,
    options: null,
    start: vi.fn( () => {
      connectionMonitorInstance.running = true;
      connectionMonitorInstance.options?.signal.addEventListener(
        'abort',
        () => promises.connectionMonitor.resolve(),
        { once: true }
      );
      return promises.connectionMonitor.promise.finally( () => {
        connectionMonitorInstance.running = false;
      } );
    } ),
    stop: vi.fn( () => {
      promises.connectionMonitor.resolve();
      return promises.connectionMonitor.promise.catch( () => {} );
    } )
  };

  const catalogPublisherInstance = {
    running: false,
    options: null,
    start: vi.fn().mockResolvedValue( undefined ),
    stop: vi.fn().mockResolvedValue( undefined )
  };

  /** Background job: start leaves it running until stop or abort. */
  const llmPricingRetrieverInstance = {
    running: false,
    options: null,
    start: vi.fn( () => {
      llmPricingRetrieverInstance.running = true;
      llmPricingRetrieverInstance.options?.signal.addEventListener(
        'abort',
        () => {
          llmPricingRetrieverInstance.running = false;
        },
        { once: true }
      );
      return Promise.resolve();
    } ),
    stop: vi.fn( () => {
      llmPricingRetrieverInstance.running = false;
      return Promise.resolve();
    } )
  };

  class KillSignError extends Error {
    name = 'KillSignError';
  };

  class UncaughtError extends Error {
    name = 'UncaughtError';
  };

  const interruption = { controller: null, KillSignError, UncaughtError };

  return {
    bindGlobalFunctionsMock: vi.fn(),
    bundleWorkflowsMock: vi.fn(),
    catalogPublisherInstance,
    configValues,
    connectionMonitorInstance,
    createCatalogMock: vi.fn().mockReturnValue( { workflowNames: [ 'demo' ] } ),
    createConnectionMock: vi.fn(),
    createWorkerMock: vi.fn(),
    flushDataMock: vi.fn().mockResolvedValue( undefined ),
    hashCatalogMock: vi.fn().mockReturnValue( 'catalog-hash' ),
    interruption,
    llmPricingRetrieverInstance,
    loadActivitiesMock: vi.fn().mockResolvedValue( { activities: {}, options: 'activity-options-source' } ),
    loadHooksMock: vi.fn().mockResolvedValue( undefined ),
    loadWorkflowsMock: vi.fn().mockResolvedValue( { workflows: [], entrypoint: 'entrypoint-source', options: 'workflow-options-source' } ),
    logIsolateSizingMock: vi.fn(),
    mainEventBusMock: { emit: vi.fn(), on: vi.fn() },
    mockConnection: { close: vi.fn().mockResolvedValue( undefined ) },
    mockLog: { error: vi.fn(), info: vi.fn(), warn: vi.fn() },
    mockWorker: { name: 'temporal-worker' },
    promises,
    resetPromises,
    serializeErrorMock: vi.fn( error => ( { name: error.name, message: error.message } ) ),
    setupClientConfigMock: vi.fn(),
    setupInstrumentationMock: vi.fn().mockResolvedValue( undefined ),
    setupInterruptionHandlerMock: vi.fn( controller => {
      interruption.controller = controller;
    } ),
    setupTelemetryMock: vi.fn(),
    setupTemporalLoggerMock: vi.fn(),
    shutdownServicesMock: vi.fn().mockResolvedValue( undefined ),
    workerRunnerInstance,
    workflowBundle: { code: 'bundle-code' }
  };
} );

const initTracing = vi.fn().mockResolvedValue( undefined );
const initCredentials = vi.fn();
const loadAllVarsMock = vi.fn();

vi.mock( '#logger', () => ( { createChildLogger: () => mockLog } ) );
vi.mock( '#helpers/error_serializer', () => ( { serializeError: serializeErrorMock } ) );
vi.mock( '#tracing', () => ( { init: initTracing } ) );
vi.mock( '#credentials/init', () => ( { init: initCredentials } ) );
vi.mock( '#bus', () => ( { mainEventBus: mainEventBusMock } ) );
vi.mock( '#temporal/client', () => ( { setupClientConfig: setupClientConfigMock } ) );
vi.mock( './config_provider.js', () => ( {
  loadAllVars: loadAllVarsMock,
  loadVars: ( ...names ) => Object.fromEntries( names.map( name => [ name, configValues[name] ] ) ),
  safeLoadVars: ( ...names ) => Object.fromEntries( names.map( name => [ name, configValues[name] ] ) )
} ) );
vi.mock( './loader/workflows.js', () => ( { loadWorkflows: loadWorkflowsMock } ) );
vi.mock( './loader/activities.js', () => ( { loadActivities: loadActivitiesMock } ) );
vi.mock( './loader/hooks.js', () => ( { loadHooks: loadHooksMock } ) );
vi.mock( './catalog_workflow/index.js', () => ( { createCatalog: createCatalogMock, hashCatalog: hashCatalogMock } ) );
vi.mock( '../../package.json', () => ( { default: { version: '9.8.7' } } ) );
vi.mock( './bundle.js', () => ( { bundleWorkflows: bundleWorkflowsMock } ) );
vi.mock( './create_connection.js', () => ( { createConnection: createConnectionMock } ) );
vi.mock( './worker_initializer.js', () => ( { createWorker: createWorkerMock } ) );
vi.mock( './telemetry.js', () => ( { setupTelemetry: setupTelemetryMock, logIsolateSizing: logIsolateSizingMock } ) );
vi.mock( './global_functions.js', () => ( { bindGlobalFunctions: bindGlobalFunctionsMock } ) );
vi.mock( './temporal_logger.js', () => ( { setupTemporalLogger: setupTemporalLoggerMock } ) );
vi.mock( './otel/index.js', () => ( { setupInstrumentation: setupInstrumentationMock } ) );
vi.mock( './log_hooks.js', () => ( {} ) );
vi.mock( './interruption.js', () => ( {
  setupInterruptionHandler: setupInterruptionHandlerMock,
  KillSignError: interruption.KillSignError,
  UncaughtError: interruption.UncaughtError
} ) );
vi.mock( './worker_runner.js', () => ( {
  WorkerRunner: vi.fn( function ( options ) {
    workerRunnerInstance.options = options;
    return workerRunnerInstance;
  } )
} ) );
vi.mock( './connection_monitor.js', () => ( {
  TemporalConnectionMonitor: vi.fn( function ( options ) {
    connectionMonitorInstance.options = options;
    return connectionMonitorInstance;
  } )
} ) );
vi.mock( './catalog_workflow/catalog_publisher.js', () => ( {
  CatalogPublisher: vi.fn( function ( options ) {
    catalogPublisherInstance.options = options;
    return catalogPublisherInstance;
  } )
} ) );
vi.mock( '../llm/pricing/job.js', () => ( {
  LLMPricingRetriever: vi.fn( function ( options ) {
    llmPricingRetrieverInstance.options = options;
    return llmPricingRetrieverInstance;
  } )
} ) );
vi.mock( './shutdown.js', () => ( { shutdownServices: shutdownServicesMock, flushData: flushDataMock } ) );

const importWorker = async () => {
  vi.resetModules();
  await import( './index.js' );
};

/** Imports the worker and waits until it is polling, which is where a healthy boot settles. */
const bootWorker = async () => {
  await importWorker();
  await vi.waitFor( () => {
    expect( workerRunnerInstance.start ).toHaveBeenCalled();
    expect( connectionMonitorInstance.start ).toHaveBeenCalled();
  } );
};

const waitForExit = () => vi.waitFor( () => expect( process.exit ).toHaveBeenCalled() );

const generatedModules = {
  entrypoint: 'entrypoint-source',
  activityOptions: 'activity-options-source',
  workflowOptions: 'workflow-options-source'
};

describe( 'worker/index', () => {
  const originalArgv = process.argv;

  beforeEach( () => {
    vi.clearAllMocks();
    resetPromises();
    bundleWorkflowsMock.mockResolvedValue( workflowBundle );
    createConnectionMock.mockResolvedValue( mockConnection );
    createWorkerMock.mockResolvedValue( mockWorker );
    workerRunnerInstance.running = false;
    workerRunnerInstance.options = null;
    connectionMonitorInstance.running = false;
    connectionMonitorInstance.options = null;
    catalogPublisherInstance.running = false;
    catalogPublisherInstance.options = null;
    llmPricingRetrieverInstance.running = false;
    llmPricingRetrieverInstance.options = null;
    interruption.controller = null;
    mockConnection.close.mockResolvedValue( undefined );
    process.argv = [ ...originalArgv.slice( 0, 2 ), '/test/caller/dir' ];
    vi.spyOn( process, 'exit' ).mockImplementation( () => undefined );
  } );

  afterEach( () => {
    process.argv = originalArgv;
    vi.restoreAllMocks();
  } );

  describe( 'startup', () => {
    it( 'wires every lifecycle component with the shared abort signal', async () => {
      const { TemporalConnectionMonitor } = await import( './connection_monitor.js' );
      const { CatalogPublisher } = await import( './catalog_workflow/catalog_publisher.js' );
      const { LLMPricingRetriever } = await import( '../llm/pricing/job.js' );
      const { WorkerRunner } = await import( './worker_runner.js' );

      await bootWorker();

      const { signal } = interruption.controller;

      expect( setupInterruptionHandlerMock ).toHaveBeenCalledWith( expect.any( AbortController ) );
      expect( setupTemporalLoggerMock ).toHaveBeenCalledOnce();
      expect( loadHooksMock ).toHaveBeenCalledWith( '/test/caller/dir' );
      expect( loadWorkflowsMock ).toHaveBeenCalledWith( '/test/caller/dir' );
      expect( loadActivitiesMock ).toHaveBeenCalledWith( '/test/caller/dir', [] );
      expect( bundleWorkflowsMock ).toHaveBeenCalledWith( generatedModules );
      expect( initCredentials ).toHaveBeenCalledOnce();
      expect( initTracing ).toHaveBeenCalledOnce();
      expect( createCatalogMock ).toHaveBeenCalledWith( { workflows: [], activities: {} } );
      expect( hashCatalogMock ).toHaveBeenCalledWith( { catalog: { workflowNames: [ 'demo' ] }, version: '9.8.7' } );
      expect( mockLog.info ).toHaveBeenCalledWith( 'Output v9.8.7 - Starting worker...' );
      expect( createConnectionMock ).toHaveBeenCalledOnce();
      expect( setupClientConfigMock ).toHaveBeenCalledWith( {
        connection: mockConnection,
        namespace: configValues.temporalNamespace
      } );
      expect( CatalogPublisher ).toHaveBeenCalledWith( {
        connection: mockConnection,
        catalog: { workflowNames: [ 'demo' ] },
        catalogHash: 'catalog-hash',
        signal
      } );
      expect( catalogPublisherInstance.start ).toHaveBeenCalledOnce();
      expect( TemporalConnectionMonitor ).toHaveBeenCalledWith( { connection: mockConnection, signal } );
      expect( LLMPricingRetriever ).toHaveBeenCalledWith( { signal } );
      expect( llmPricingRetrieverInstance.start ).toHaveBeenCalledOnce();
      expect( createWorkerMock ).toHaveBeenCalledWith( {
        connection: mockConnection,
        workflowBundle,
        activities: {},
        workflows: []
      } );
      expect( logIsolateSizingMock ).toHaveBeenCalledWith( { worker: mockWorker } );
      expect( setupTelemetryMock ).toHaveBeenCalledWith( { worker: mockWorker } );
      expect( WorkerRunner ).toHaveBeenCalledWith( { worker: mockWorker, signal } );
    } );

    it( 'bundles the workflows after loading the activities and before creating the catalog', async () => {
      await bootWorker();

      expect( loadActivitiesMock.mock.invocationCallOrder[0] )
        .toBeLessThan( bundleWorkflowsMock.mock.invocationCallOrder[0] );
      expect( bundleWorkflowsMock.mock.invocationCallOrder[0] )
        .toBeLessThan( createCatalogMock.mock.invocationCallOrder[0] );
    } );

    it( 'validates every env var after binding the globals and before loading the hooks', async () => {
      await bootWorker();

      expect( bindGlobalFunctionsMock.mock.invocationCallOrder[0] )
        .toBeLessThan( loadAllVarsMock.mock.invocationCallOrder[0] );
      expect( loadAllVarsMock.mock.invocationCallOrder[0] )
        .toBeLessThan( loadHooksMock.mock.invocationCallOrder[0] );
    } );

    it( 'sets up the instrumentation after validating the env vars and before loading user code', async () => {
      await bootWorker();

      expect( setupInstrumentationMock ).toHaveBeenCalledOnce();
      expect( loadAllVarsMock.mock.invocationCallOrder[0] )
        .toBeLessThan( setupInstrumentationMock.mock.invocationCallOrder[0] );
      expect( setupInstrumentationMock.mock.invocationCallOrder[0] )
        .toBeLessThan( loadHooksMock.mock.invocationCallOrder[0] );
    } );

    it( 'stops before loading the project or connecting when an env var is invalid', async () => {
      loadAllVarsMock.mockImplementationOnce( () => {
        throw new Error( 'Invalid value for environment variable OUTPUT_CATALOG_ID' );
      } );

      await importWorker();
      await waitForExit();

      expect( setupInstrumentationMock ).not.toHaveBeenCalled();
      expect( loadHooksMock ).not.toHaveBeenCalled();
      expect( bundleWorkflowsMock ).not.toHaveBeenCalled();
      expect( initCredentials ).not.toHaveBeenCalled();
      expect( createConnectionMock ).not.toHaveBeenCalled();
      expect( mockLog.error ).toHaveBeenCalledWith( 'Worker error', {
        error: expect.objectContaining( { message: 'Invalid value for environment variable OUTPUT_CATALOG_ID' } )
      } );
      expect( process.exit ).toHaveBeenCalledWith( 1 );
    } );

    it( 'creates the worker before publishing the catalog, but runs it only after', async () => {
      await bootWorker();

      // A worker that fails to be created never replaces the catalog, and it never polls before its catalog is published.
      expect( createWorkerMock.mock.invocationCallOrder[0] )
        .toBeLessThan( catalogPublisherInstance.start.mock.invocationCallOrder[0] );
      expect( setupTelemetryMock.mock.invocationCallOrder[0] )
        .toBeLessThan( catalogPublisherInstance.start.mock.invocationCallOrder[0] );
      expect( catalogPublisherInstance.start.mock.invocationCallOrder[0] )
        .toBeLessThan( workerRunnerInstance.start.mock.invocationCallOrder[0] );
    } );

    it( 'starts the llm pricing retriever after publishing the catalog and before running the worker', async () => {
      await bootWorker();

      expect( catalogPublisherInstance.start.mock.invocationCallOrder[0] )
        .toBeLessThan( llmPricingRetrieverInstance.start.mock.invocationCallOrder[0] );
      expect( llmPricingRetrieverInstance.start.mock.invocationCallOrder[0] )
        .toBeLessThan( workerRunnerInstance.start.mock.invocationCallOrder[0] );
    } );

    it( 'stops advancing through startup once the signal aborts', async () => {
      loadHooksMock.mockImplementationOnce( async () => {
        interruption.controller.abort( new interruption.KillSignError( 'SIGTERM' ) );
      } );

      await importWorker();
      await waitForExit();

      expect( loadWorkflowsMock ).not.toHaveBeenCalled();
      expect( createConnectionMock ).not.toHaveBeenCalled();
      expect( mockLog.error ).not.toHaveBeenCalled();
      expect( process.exit ).toHaveBeenCalledWith( 0 );
    } );
  } );

  describe( 'build only (--check)', () => {
    beforeEach( () => {
      process.argv = [ ...originalArgv.slice( 0, 2 ), '/test/caller/dir', '--check' ];
    } );

    it( 'bundles the workflows, builds the catalog and exits successfully without connecting to Temporal', async () => {
      await importWorker();
      await waitForExit();

      expect( bundleWorkflowsMock ).toHaveBeenCalledWith( generatedModules );
      expect( createCatalogMock ).toHaveBeenCalledOnce();
      expect( hashCatalogMock ).toHaveBeenCalledWith( { catalog: { workflowNames: [ 'demo' ] }, version: '9.8.7' } );
      expect( loadAllVarsMock ).not.toHaveBeenCalled();
      expect( setupInstrumentationMock ).not.toHaveBeenCalled();
      expect( initCredentials ).not.toHaveBeenCalled();
      expect( initTracing ).not.toHaveBeenCalled();
      expect( createConnectionMock ).not.toHaveBeenCalled();
      expect( catalogPublisherInstance.start ).not.toHaveBeenCalled();
      expect( createWorkerMock ).not.toHaveBeenCalled();
      expect( mockLog.error ).not.toHaveBeenCalled();
      expect( process.exit ).toHaveBeenCalledWith( 0 );
    } );

    it( 'reports a bundling failure as a build error, without firing the worker error hooks', async () => {
      bundleWorkflowsMock.mockRejectedValueOnce( new Error( 'node:fs is not allowed' ) );

      await importWorker();
      await waitForExit();

      expect( createCatalogMock ).not.toHaveBeenCalled();
      expect( mockLog.error ).toHaveBeenCalledWith( 'Build error', {
        error: expect.objectContaining( { message: 'node:fs is not allowed' } )
      } );
      expect( mainEventBusMock.emit ).not.toHaveBeenCalledWith( BusEventType.WORKER_ERROR, expect.anything() );
      expect( process.exit ).toHaveBeenCalledWith( 1 );
    } );
  } );

  describe( 'clean termination', () => {
    it( 'shuts every service down and exits successfully on a kill signal', async () => {
      await bootWorker();

      interruption.controller.abort( new interruption.KillSignError( 'SIGTERM' ) );
      await waitForExit();

      expect( shutdownServicesMock ).toHaveBeenCalledOnce();
      expect( shutdownServicesMock ).toHaveBeenCalledWith( {
        workerRunner: workerRunnerInstance,
        connectionMonitor: connectionMonitorInstance,
        catalogPublisher: catalogPublisherInstance,
        llmPricingRetriever: llmPricingRetrieverInstance,
        connection: mockConnection
      } );
      expect( mockLog.error ).not.toHaveBeenCalled();
      expect( mainEventBusMock.emit ).not.toHaveBeenCalledWith( BusEventType.WORKER_ERROR, expect.anything() );
      expect( mockLog.info ).toHaveBeenCalledWith( 'Shutting down', {
        workerShutdownForceTimeMs: 20_000,
        workerShutdownGraceTimeMs: 15_000,
        hookFlushTimeoutMs: 5000,
        otelFlushTimeoutMs: 5000
      } );
      expect( mockLog.info ).toHaveBeenCalledWith( 'Bye', { exitCode: 0, shutdownDurationMs: expect.any( Number ) } );
      expect( process.exit ).toHaveBeenCalledWith( 0 );
    } );

    it( 'does not report the worker as terminated when a signal ended the run', async () => {
      await bootWorker();

      interruption.controller.abort( new interruption.KillSignError( 'SIGTERM' ) );
      await waitForExit();

      expect( mockLog.info ).not.toHaveBeenCalledWith( 'Worker terminated' );
    } );

    it( 'exits successfully when the worker run rejects after a kill signal', async () => {
      await bootWorker();

      interruption.controller.abort( new interruption.KillSignError( 'SIGTERM' ) );
      promises.workerRunner.reject( new Error( 'Worker still in use' ) );
      await waitForExit();

      expect( mockLog.error ).not.toHaveBeenCalledWith( 'Worker error', expect.anything() );
      expect( mainEventBusMock.emit ).not.toHaveBeenCalledWith( BusEventType.WORKER_ERROR, expect.anything() );
      expect( process.exit ).toHaveBeenCalledWith( 0 );
    } );

    it( 'reports a terminated worker when the run ends without an abort', async () => {
      await bootWorker();

      promises.connectionMonitor.resolve();
      await waitForExit();

      expect( mockLog.info ).toHaveBeenCalledWith( 'Worker terminated' );
      expect( process.exit ).toHaveBeenCalledWith( 0 );
    } );

    it( 'flushes the buffered data after shutting the services down and before exiting', async () => {
      await bootWorker();

      interruption.controller.abort( new interruption.KillSignError( 'SIGTERM' ) );
      await waitForExit();

      expect( flushDataMock ).toHaveBeenCalledOnce();
      expect( shutdownServicesMock.mock.invocationCallOrder[0] )
        .toBeLessThan( flushDataMock.mock.invocationCallOrder[0] );
      expect( flushDataMock.mock.invocationCallOrder[0] )
        .toBeLessThan( process.exit.mock.invocationCallOrder[0] );
    } );
  } );

  describe( 'failures', () => {
    it( 'reports an uncaught error captured by the interruption handler', async () => {
      const cause = new Error( 'boom' );
      await bootWorker();

      const fault = new interruption.UncaughtError( 'uncaughtException', { cause } );
      interruption.controller.abort( fault );
      await waitForExit();

      expect( mockLog.error ).toHaveBeenCalledWith( 'Worker error', {
        error: expect.objectContaining( { name: 'UncaughtError', message: 'uncaughtException' } )
      } );
      expect( mainEventBusMock.emit ).toHaveBeenCalledWith( BusEventType.WORKER_ERROR, { error: fault } );
      expect( process.exit ).toHaveBeenCalledWith( 1 );
    } );

    it( 'reports a lost connection and shuts down', async () => {
      const error = new Error( 'connection lost' );
      await bootWorker();

      promises.connectionMonitor.reject( error );
      await waitForExit();

      expect( shutdownServicesMock ).toHaveBeenCalledOnce();
      expect( serializeErrorMock ).toHaveBeenCalledWith( error );
      expect( mockLog.error ).toHaveBeenCalledWith( 'Worker error', {
        error: expect.objectContaining( { message: 'connection lost' } )
      } );
      expect( mainEventBusMock.emit ).toHaveBeenCalledWith( BusEventType.WORKER_ERROR, { error } );
      expect( process.exit ).toHaveBeenCalledWith( 1 );
    } );

    it( 'reports a failed worker run', async () => {
      const error = new Error( 'worker crashed' );
      await bootWorker();

      promises.workerRunner.reject( error );
      await waitForExit();

      expect( shutdownServicesMock ).toHaveBeenCalledOnce();
      expect( mockLog.error ).toHaveBeenCalledWith( 'Worker error', {
        error: expect.objectContaining( { message: 'worker crashed' } )
      } );
      expect( process.exit ).toHaveBeenCalledWith( 1 );
    } );

    it( 'never runs the worker when publishing the catalog fails', async () => {
      catalogPublisherInstance.start.mockRejectedValueOnce( new Error( 'catalog failed' ) );

      await importWorker();
      await waitForExit();

      expect( createWorkerMock ).toHaveBeenCalledOnce();
      expect( workerRunnerInstance.start ).not.toHaveBeenCalled();
      expect( shutdownServicesMock ).toHaveBeenCalledWith( expect.objectContaining( {
        workerRunner: workerRunnerInstance,
        catalogPublisher: catalogPublisherInstance,
        llmPricingRetriever: null
      } ) );
      expect( shutdownServicesMock ).toHaveBeenCalledOnce();
      expect( mockLog.error ).toHaveBeenCalledWith( 'Worker error', {
        error: expect.objectContaining( { message: 'catalog failed' } )
      } );
      expect( process.exit ).toHaveBeenCalledWith( 1 );
    } );

    it( 'never publishes the catalog when creating the worker fails', async () => {
      createWorkerMock.mockRejectedValueOnce( new Error( 'worker create failed' ) );

      await importWorker();
      await waitForExit();

      expect( catalogPublisherInstance.start ).not.toHaveBeenCalled();
      expect( workerRunnerInstance.start ).not.toHaveBeenCalled();
      expect( shutdownServicesMock ).toHaveBeenCalledWith( expect.objectContaining( {
        workerRunner: null,
        catalogPublisher: null,
        llmPricingRetriever: null,
        connection: mockConnection
      } ) );
      expect( process.exit ).toHaveBeenCalledWith( 1 );
    } );
  } );
} );

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const { logMock } = vi.hoisted( () => ( { logMock: { warn: vi.fn() } } ) );

vi.mock( '#logger', () => ( { createChildLogger: () => logMock } ) );

const workerTuner = {
  tunerOptions: { targetMemoryUsage: 0.8, targetCpuUsage: 0.9 },
  activityTaskSlotOptions: { minimumSlots: 1, maximumSlots: 100, rampThrottle: '50ms' }
};

/*
  One entry per config name.
  - envVar: the environment variable it reads
  - defaultValue: the value when the variable is unset (omitted when the variable is required)
  - valid: [ raw env value, expected parsed value ]
  - invalid: raw env values that must be rejected
*/
const configCases = {
  temporalAddress: {
    envVar: 'TEMPORAL_ADDRESS',
    defaultValue: 'localhost:7233',
    valid: [ [ 'temporal:7233', 'temporal:7233' ] ],
    invalid: []
  },
  temporalApiKey: {
    envVar: 'TEMPORAL_API_KEY',
    defaultValue: undefined,
    valid: [ [ 'secret-key', 'secret-key' ] ],
    invalid: []
  },
  temporalGrpcProxy: {
    envVar: 'TEMPORAL_GRPC_PROXY',
    defaultValue: undefined,
    valid: [ [ 'proxy:8080', 'proxy:8080' ] ],
    invalid: [ 'http://proxy:8080' ]
  },
  temporalLogLevel: {
    envVar: 'OUTPUT_TEMPORAL_LOG_LEVEL',
    defaultValue: 'INFO',
    valid: [ [ 'debug', 'DEBUG' ], [ 'WARN', 'WARN' ], [ '', 'INFO' ] ],
    invalid: [ 'verbose' ]
  },
  temporalNamespace: {
    envVar: 'TEMPORAL_NAMESPACE',
    defaultValue: 'default',
    valid: [ [ 'my-ns', 'my-ns' ] ],
    invalid: []
  },
  workerMaxCachedWorkflows: {
    envVar: 'TEMPORAL_MAX_CACHED_WORKFLOWS',
    defaultValue: undefined,
    valid: [ [ '500', 500 ], [ '', undefined ] ],
    invalid: [ '0', '-1', '1.5', 'abc' ]
  },
  workerMaxConcurrentActivityTaskExecutions: {
    envVar: 'TEMPORAL_MAX_CONCURRENT_ACTIVITY_TASK_EXECUTIONS',
    defaultValue: 40,
    valid: [ [ '10', 10 ], [ '', 40 ] ],
    invalid: [ '0', '-1', 'abc' ]
  },
  workerMaxConcurrentActivityTaskPolls: {
    envVar: 'TEMPORAL_MAX_CONCURRENT_ACTIVITY_TASK_POLLS',
    defaultValue: 5,
    valid: [ [ '3', 3 ], [ '', 5 ] ],
    invalid: [ '0', 'abc' ]
  },
  workerMaxConcurrentWorkflowTaskExecutions: {
    envVar: 'TEMPORAL_MAX_CONCURRENT_WORKFLOW_TASK_EXECUTIONS',
    defaultValue: undefined,
    valid: [ [ '50', 50 ], [ '', undefined ] ],
    invalid: [ '0', 'abc' ]
  },
  workerMaxConcurrentWorkflowTaskPolls: {
    envVar: 'TEMPORAL_MAX_CONCURRENT_WORKFLOW_TASK_POLLS',
    defaultValue: 5,
    valid: [ [ '7', 7 ], [ '', 5 ] ],
    invalid: [ '0', 'abc' ]
  },
  workerShutdownForceTimeMs: {
    envVar: 'TEMPORAL_SHUTDOWN_FORCE_TIME',
    defaultValue: 20_000,
    valid: [
      [ '0', 0 ],
      [ '15000', 15_000 ],
      [ '250ms', 250 ],
      [ '90s', 90_000 ],
      [ '2m', 120_000 ],
      [ '1h', 3_600_000 ],
      [ '1d', 86_400_000 ],
      [ '1.5s', 1_500 ],
      [ '15 s', 15_000 ],
      [ '15S', 15_000 ],
      [ '', 20_000 ]
    ],
    invalid: [ '1.5', '-5s', '5w', '5 minutes', 's', 'soon' ]
  },
  workerShutdownGraceTimeMs: {
    envVar: 'TEMPORAL_SHUTDOWN_GRACE_TIME',
    defaultValue: 15_000,
    valid: [ [ '10s', 10_000 ], [ '2M', 120_000 ], [ '', 15_000 ] ],
    invalid: [ '-5s', 'soon' ]
  },
  workerTelemetryIntervalMs: {
    envVar: 'OUTPUT_WORKER_TELEMETRY_INTERVAL_MS',
    defaultValue: 0,
    valid: [ [ '0', 0 ], [ '30000', 30_000 ], [ '', 0 ] ],
    invalid: [ '-1', 'abc' ]
  },
  workerThreadPoolSize: {
    envVar: 'TEMPORAL_WORKFLOW_THREAD_POOL_SIZE',
    defaultValue: undefined,
    valid: [ [ '2', 2 ], [ '', undefined ] ],
    invalid: [ '0', 'abc' ]
  },
  workerTuner: {
    envVar: 'TEMPORAL_WORKER_TUNER',
    defaultValue: undefined,
    valid: [ [ JSON.stringify( workerTuner ), workerTuner ], [ '', undefined ] ],
    invalid: [ 'not-json', JSON.stringify( { unknown: true } ) ]
  },
  activityHeartbeatEnabled: {
    envVar: 'OUTPUT_ACTIVITY_HEARTBEAT_ENABLED',
    defaultValue: true,
    valid: [ [ 'true', true ], [ '1', true ], [ 'on', true ], [ 'false', false ], [ '0', false ], [ 'off', false ] ],
    invalid: []
  },
  activityHeartbeatIntervalMs: {
    envVar: 'OUTPUT_ACTIVITY_HEARTBEAT_INTERVAL_MS',
    defaultValue: 120_000,
    valid: [ [ '60000', 60_000 ], [ '', 120_000 ] ],
    invalid: [ '0', 'abc' ]
  },
  catalogId: {
    envVar: 'OUTPUT_CATALOG_ID',
    required: true,
    valid: [ [ 'test-catalog', 'test-catalog' ], [ 'me@example.com', 'me@example.com' ] ],
    invalid: [ 'invalid space', '' ]
  },
  hookFlushTimeoutMs: {
    envVar: 'OUTPUT_HOOK_FLUSH_TIMEOUT_MS',
    defaultValue: 5_000,
    valid: [ [ '1000', 1_000 ], [ '', 5_000 ] ],
    invalid: [ '0', 'abc' ]
  },
  otelEnabled: {
    envVar: 'OUTPUT_OTEL_ENABLED',
    defaultValue: false,
    valid: [ [ 'true', true ], [ '1', true ], [ 'on', true ], [ 'false', false ], [ '0', false ], [ '', false ] ],
    invalid: []
  },
  otelFlushTimeoutMs: {
    envVar: 'OUTPUT_OTEL_FLUSH_TIMEOUT_MS',
    defaultValue: 5_000,
    valid: [ [ '1000', 1_000 ], [ '', 5_000 ] ],
    invalid: [ '0', 'abc' ]
  }
};

/** Imports a fresh module so the loaded vars cache starts empty */
const importLoadVars = async () => {
  vi.resetModules();
  const { loadVars } = await import( './config_provider.js' );
  return loadVars;
};

describe( 'worker/config_provider', () => {
  beforeEach( () => {
    Object.values( configCases ).forEach( ( { envVar } ) => vi.stubEnv( envVar, undefined ) );
    logMock.warn.mockClear();
  } );

  afterEach( () => {
    vi.unstubAllEnvs();
  } );

  it( 'throws for a config name that does not exist', async () => {
    const loadVars = await importLoadVars();

    expect( () => loadVars( 'nonExistentVar' ) ).toThrow( 'Invalid config "nonExistentVar"' );
  } );

  it( 'returns the cached value on later calls, without reading the environment again', async () => {
    vi.stubEnv( 'TEMPORAL_ADDRESS', 'first:7233' );
    const loadVars = await importLoadVars();
    loadVars( 'temporalAddress' );

    vi.stubEnv( 'TEMPORAL_ADDRESS', 'second:7233' );

    expect( loadVars( 'temporalAddress' ) ).toEqual( { temporalAddress: 'first:7233' } );
  } );

  it( 'caches the names loaded before an invalid one, but not the invalid one', async () => {
    vi.stubEnv( 'TEMPORAL_ADDRESS', 'first:7233' );
    vi.stubEnv( 'OUTPUT_WORKER_TELEMETRY_INTERVAL_MS', 'abc' );
    const loadVars = await importLoadVars();

    expect( () => loadVars( 'temporalAddress', 'workerTelemetryIntervalMs' ) ).toThrow( 'OUTPUT_WORKER_TELEMETRY_INTERVAL_MS' );

    vi.stubEnv( 'TEMPORAL_ADDRESS', 'second:7233' );
    vi.stubEnv( 'OUTPUT_WORKER_TELEMETRY_INTERVAL_MS', '1000' );

    expect( loadVars( 'temporalAddress', 'workerTelemetryIntervalMs' ) ).toEqual( {
      temporalAddress: 'first:7233',
      workerTelemetryIntervalMs: 1000
    } );
  } );

  describe( 'loadAllVars', () => {
    /** Imports a fresh module so the loaded vars cache starts empty */
    const importConfigProvider = async () => {
      vi.resetModules();
      return import( './config_provider.js' );
    };

    it( 'loads every config name', async () => {
      vi.stubEnv( 'OUTPUT_CATALOG_ID', 'catalog' );
      const { loadAllVars } = await importConfigProvider();

      expect( Object.keys( loadAllVars() ).sort() ).toEqual( Object.keys( configCases ).sort() );
    } );

    it( 'throws on an invalid env var', async () => {
      vi.stubEnv( 'OUTPUT_CATALOG_ID', 'catalog' );
      vi.stubEnv( 'OUTPUT_WORKER_TELEMETRY_INTERVAL_MS', 'abc' );
      const { loadAllVars } = await importConfigProvider();

      expect( () => loadAllVars() ).toThrow( 'Invalid value for environment variable OUTPUT_WORKER_TELEMETRY_INTERVAL_MS' );
    } );

    it( 'reports every invalid env var in a single ValidationError, one per line', async () => {
      vi.stubEnv( 'OUTPUT_CATALOG_ID', 'catalog' );
      vi.stubEnv( 'TEMPORAL_MAX_CACHED_WORKFLOWS', '-5' );
      vi.stubEnv( 'OUTPUT_WORKER_TELEMETRY_INTERVAL_MS', 'abc' );
      const { loadAllVars } = await importConfigProvider();
      const { ValidationError } = await import( '#errors' );

      expect( () => loadAllVars() ).toThrow( ValidationError );
      expect( () => loadAllVars() ).toThrow( new RegExp( [
        '^Invalid value for environment variable TEMPORAL_MAX_CACHED_WORKFLOWS: [^\\n]+',
        'Invalid value for environment variable OUTPUT_WORKER_TELEMETRY_INTERVAL_MS: [^\\n]+$'
      ].join( '\\n' ) ) );
    } );

    it( 'keeps the valid values cached when another env var is invalid', async () => {
      vi.stubEnv( 'OUTPUT_CATALOG_ID', 'catalog' );
      vi.stubEnv( 'TEMPORAL_ADDRESS', 'first:7233' );
      vi.stubEnv( 'OUTPUT_WORKER_TELEMETRY_INTERVAL_MS', 'abc' );
      const { loadAllVars } = await importConfigProvider();
      expect( () => loadAllVars() ).toThrow();

      vi.stubEnv( 'TEMPORAL_ADDRESS', 'second:7233' );
      vi.stubEnv( 'OUTPUT_WORKER_TELEMETRY_INTERVAL_MS', '1000' );

      expect( loadAllVars() ).toMatchObject( { temporalAddress: 'first:7233', workerTelemetryIntervalMs: 1000 } );
    } );

    it( 'reuses the values already loaded by loadVars', async () => {
      vi.stubEnv( 'OUTPUT_CATALOG_ID', 'catalog' );
      vi.stubEnv( 'TEMPORAL_ADDRESS', 'first:7233' );
      const { loadAllVars, loadVars } = await importConfigProvider();
      loadVars( 'temporalAddress' );

      vi.stubEnv( 'TEMPORAL_ADDRESS', 'second:7233' );

      expect( loadAllVars() ).toMatchObject( { temporalAddress: 'first:7233' } );
    } );

    it( 'caches the values, so later loadVars calls do not read the environment again', async () => {
      vi.stubEnv( 'OUTPUT_CATALOG_ID', 'catalog' );
      vi.stubEnv( 'TEMPORAL_ADDRESS', 'first:7233' );
      const { loadAllVars, loadVars } = await importConfigProvider();
      loadAllVars();

      vi.stubEnv( 'TEMPORAL_ADDRESS', 'second:7233' );

      expect( loadVars( 'temporalAddress' ) ).toEqual( { temporalAddress: 'first:7233' } );
    } );
  } );

  describe( 'safeLoadVars', () => {
    /** Imports a fresh module so the loaded vars cache starts empty */
    const importConfigProvider = async () => {
      vi.resetModules();
      return import( './config_provider.js' );
    };

    it( 'returns the parsed values without warning when they are valid', async () => {
      vi.stubEnv( 'OUTPUT_HOOK_FLUSH_TIMEOUT_MS', '1000' );
      vi.stubEnv( 'OUTPUT_OTEL_FLUSH_TIMEOUT_MS', '2000' );
      const { safeLoadVars } = await importConfigProvider();

      expect( safeLoadVars( 'hookFlushTimeoutMs', 'otelFlushTimeoutMs' ) ).toEqual( { hookFlushTimeoutMs: 1_000, otelFlushTimeoutMs: 2_000 } );
      expect( logMock.warn ).not.toHaveBeenCalled();
    } );

    it( 'falls back to the default and warns when the value is invalid', async () => {
      vi.stubEnv( 'OUTPUT_OTEL_FLUSH_TIMEOUT_MS', 'abc' );
      const { safeLoadVars } = await importConfigProvider();

      expect( safeLoadVars( 'otelFlushTimeoutMs' ) ).toEqual( { otelFlushTimeoutMs: 5_000 } );
      expect( logMock.warn ).toHaveBeenCalledOnce();
      expect( logMock.warn ).toHaveBeenCalledWith(
        expect.stringContaining( 'Invalid value for environment variable OUTPUT_OTEL_FLUSH_TIMEOUT_MS, using default 5000' )
      );
    } );

    it( 'warns once per config, while every read still falls back to the default', async () => {
      vi.stubEnv( 'OUTPUT_HOOK_FLUSH_TIMEOUT_MS', 'abc' );
      vi.stubEnv( 'OUTPUT_OTEL_FLUSH_TIMEOUT_MS', 'abc' );
      const { safeLoadVars } = await importConfigProvider();

      safeLoadVars( 'otelFlushTimeoutMs' );
      expect( safeLoadVars( 'otelFlushTimeoutMs', 'hookFlushTimeoutMs' ) ).toEqual( { otelFlushTimeoutMs: 5_000, hookFlushTimeoutMs: 5_000 } );

      expect( logMock.warn ).toHaveBeenCalledTimes( 2 );
      expect( logMock.warn ).toHaveBeenNthCalledWith( 1, expect.stringContaining( 'OUTPUT_OTEL_FLUSH_TIMEOUT_MS' ) );
      expect( logMock.warn ).toHaveBeenNthCalledWith( 2, expect.stringContaining( 'OUTPUT_HOOK_FLUSH_TIMEOUT_MS' ) );
    } );

    it( 'returns undefined and warns when an invalid value has no default', async () => {
      vi.stubEnv( 'TEMPORAL_MAX_CACHED_WORKFLOWS', 'abc' );
      const { safeLoadVars } = await importConfigProvider();

      expect( safeLoadVars( 'workerMaxCachedWorkflows' ) ).toEqual( { workerMaxCachedWorkflows: undefined } );
      expect( logMock.warn ).toHaveBeenCalledWith( expect.stringContaining( 'Invalid value for environment variable TEMPORAL_MAX_CACHED' ) );
    } );

    it( 'does not cache the fallback, so loadVars still rejects the invalid value', async () => {
      vi.stubEnv( 'OUTPUT_OTEL_FLUSH_TIMEOUT_MS', 'abc' );
      const { safeLoadVars, loadVars } = await importConfigProvider();
      safeLoadVars( 'otelFlushTimeoutMs' );

      expect( () => loadVars( 'otelFlushTimeoutMs' ) ).toThrow( 'Invalid value for environment variable OUTPUT_OTEL_FLUSH_TIMEOUT_MS' );
    } );

    it( 'returns the values already cached by loadVars', async () => {
      vi.stubEnv( 'OUTPUT_HOOK_FLUSH_TIMEOUT_MS', '1000' );
      const { safeLoadVars, loadVars } = await importConfigProvider();
      loadVars( 'hookFlushTimeoutMs' );

      vi.stubEnv( 'OUTPUT_HOOK_FLUSH_TIMEOUT_MS', 'abc' );

      expect( safeLoadVars( 'hookFlushTimeoutMs' ) ).toEqual( { hookFlushTimeoutMs: 1_000 } );
      expect( logMock.warn ).not.toHaveBeenCalled();
    } );

    it( 'throws for a config name that does not exist', async () => {
      const { safeLoadVars } = await importConfigProvider();

      expect( () => safeLoadVars( 'nonExistentVar' ) ).toThrow( 'Invalid config "nonExistentVar"' );
    } );
  } );

  Object.entries( configCases ).forEach( ( [ name, { envVar, defaultValue, required, valid, invalid } ] ) => {
    describe( `${name} (${envVar})`, () => {
      if ( required ) {
        it( 'throws when unset', async () => {
          const loadVars = await importLoadVars();

          expect( () => loadVars( name ) ).toThrow( `Invalid value for environment variable ${envVar}` );
        } );
      } else {
        it( 'uses the default when unset', async () => {
          const loadVars = await importLoadVars();

          expect( loadVars( name ) ).toEqual( { [name]: defaultValue } );
        } );
      }

      it.each( valid )( 'parses %j', async ( raw, expected ) => {
        vi.stubEnv( envVar, raw );
        const loadVars = await importLoadVars();

        expect( loadVars( name ) ).toEqual( { [name]: expected } );
      } );

      if ( invalid.length > 0 ) {
        it.each( invalid )( 'rejects %j', async raw => {
          vi.stubEnv( envVar, raw );
          const loadVars = await importLoadVars();

          expect( () => loadVars( name ) ).toThrow( `Invalid value for environment variable ${envVar}` );
        } );
      }
    } );
  } );
} );

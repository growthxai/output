import * as z from 'zod';
import { isStringboolTrue, convertDurationToMs, durationPattern } from '#helpers/string';
import { workerTunerEnvSchema } from './configs_tuner_schema.js';
import { ValidationError } from '#errors';
import { createChildLogger } from '#logger';

const log = createChildLogger( 'Config Provider' );

const coalesceEmptyString = v => v === '' ? undefined : v;

const grpcSchema = z.string().optional().refine(
  v => !v || !v.includes( '://' ),
  'TEMPORAL_GRPC_PROXY must be host:port without a scheme (e.g. "proxy:8080", not "http://proxy:8080")'
);

const logLevels = [ 'TRACE', 'DEBUG', 'INFO', 'WARN', 'ERROR' ];
const logLevelSchema = z.preprocess( v => coalesceEmptyString( v )?.toUpperCase(), z.enum( logLevels ).default( 'INFO' ) );
const durationMsSchema = z.preprocess( coalesceEmptyString, z.string().regex( durationPattern ).transform( convertDurationToMs ).optional() );
const positiveNumberSchema = z.preprocess( coalesceEmptyString, z.coerce.number().int().positive().optional() );
const nonNegativeNumberSchema = z.preprocess( coalesceEmptyString, z.coerce.number().int().nonnegative().optional() );

/*
  Config name -> [ environment variable, schema ]. Notes on the less obvious ones:

  - TEMPORAL_GRPC_PROXY: HTTP CONNECT proxy as a bare host:port, since Temporal's native option is not a URL.
  - OUTPUT_TEMPORAL_LOG_LEVEL: verbosity of the Temporal SDK and Core logs. Takes Temporal levels, not Winston ones, case-insensitive.
  - TEMPORAL_MAX_CONCURRENT_ACTIVITY_TASK_EXECUTIONS: each step (API, LLM, etc.) call is one activity. Lower it to reduce memory pressure.
  - TEMPORAL_MAX_CONCURRENT_WORKFLOW_TASK_EXECUTIONS: workflow tasks are short state transitions, so this is rarely the throughput limit. Left unset so @temporalio/worker applies its default of 40, reported as workflowTaskSlots by the 'Worker sizing' log.
  - TEMPORAL_MAX_CACHED_WORKFLOWS: sticky workflow LRU cache. Left unset so @temporalio/worker sizes it from the isolate heap limit,
    assuming roughly 600 cached workflows per GB. Set it when payloads are heavier; the 'Worker sizing' log reports the resolved value.
  - TEMPORAL_WORKFLOW_THREAD_POOL_SIZE: each thread is a V8 isolate and NODE_OPTIONS heap caps apply per isolate, so it multiplies the heap the process can commit. Left unset so @temporalio/worker picks 1 with reuseV8Context, 2 without.
  - TEMPORAL_MAX_CONCURRENT_*_TASK_POLLS: how aggressively the worker pulls tasks from Temporal.
  - TEMPORAL_WORKER_TUNER: JSON-encoded Temporal worker tuner options, replacing the concurrent task execution limits.
  - TEMPORAL_SHUTDOWN_GRACE_TIME: when in-flight activities are asked to cancel during the drain.
  - TEMPORAL_SHUTDOWN_FORCE_TIME: when the drain gives up. The worst case shutdown is this plus the longer of OUTPUT_HOOK_FLUSH_TIMEOUT_MS and OUTPUT_OTEL_FLUSH_TIMEOUT_MS, which must fit the window the platform allows before SIGKILL (30s by default on Render and Kubernetes).
  - OUTPUT_HOOK_FLUSH_TIMEOUT_MS: how long pending hook callbacks are awaited after the drain, before exiting anyway.
  - OUTPUT_OTEL_ENABLED: opts into exporting Temporal's OpenTelemetry spans. The endpoint and the other OTEL_* variables are read by the OpenTelemetry packages themselves, not here.
  - OUTPUT_OTEL_FLUSH_TIMEOUT_MS: how long queued spans are awaited after the drain, in parallel with the hook callbacks, whatever the exporter's own timeout.

  Reference: https://typescript.temporal.io/api/interfaces/worker.WorkerOptions
*/
const envVarMapping = {
  temporalAddress: [ 'TEMPORAL_ADDRESS', z.string().default( 'localhost:7233' ) ],
  temporalApiKey: [ 'TEMPORAL_API_KEY', z.string().optional() ],
  temporalGrpcProxy: [ 'TEMPORAL_GRPC_PROXY', grpcSchema ],
  temporalLogLevel: [ 'OUTPUT_TEMPORAL_LOG_LEVEL', logLevelSchema ],
  temporalNamespace: [ 'TEMPORAL_NAMESPACE', z.string().optional().default( 'default' ) ],

  workerMaxCachedWorkflows: [ 'TEMPORAL_MAX_CACHED_WORKFLOWS', positiveNumberSchema ],
  workerMaxConcurrentActivityTaskExecutions: [ 'TEMPORAL_MAX_CONCURRENT_ACTIVITY_TASK_EXECUTIONS', positiveNumberSchema.default( 40 ) ],
  workerMaxConcurrentActivityTaskPolls: [ 'TEMPORAL_MAX_CONCURRENT_ACTIVITY_TASK_POLLS', positiveNumberSchema.default( 5 ) ],
  workerMaxConcurrentWorkflowTaskExecutions: [ 'TEMPORAL_MAX_CONCURRENT_WORKFLOW_TASK_EXECUTIONS', positiveNumberSchema ],
  workerMaxConcurrentWorkflowTaskPolls: [ 'TEMPORAL_MAX_CONCURRENT_WORKFLOW_TASK_POLLS', positiveNumberSchema.default( 5 ) ],
  workerShutdownForceTimeMs: [ 'TEMPORAL_SHUTDOWN_FORCE_TIME', durationMsSchema.default( 20_000 ) ],
  workerShutdownGraceTimeMs: [ 'TEMPORAL_SHUTDOWN_GRACE_TIME', durationMsSchema.default( 15_000 ) ],
  workerTelemetryIntervalMs: [ 'OUTPUT_WORKER_TELEMETRY_INTERVAL_MS', nonNegativeNumberSchema.default( 0 ) ],
  workerThreadPoolSize: [ 'TEMPORAL_WORKFLOW_THREAD_POOL_SIZE', positiveNumberSchema ],
  workerTuner: [ 'TEMPORAL_WORKER_TUNER', workerTunerEnvSchema ],

  activityHeartbeatEnabled: [ 'OUTPUT_ACTIVITY_HEARTBEAT_ENABLED', z.transform( v => v === undefined ? true : isStringboolTrue( v ) ) ],
  activityHeartbeatIntervalMs: [ 'OUTPUT_ACTIVITY_HEARTBEAT_INTERVAL_MS', positiveNumberSchema.default( 2 * 60 * 1000 ) ],

  catalogId: [ 'OUTPUT_CATALOG_ID', z.string().regex( /^[a-z0-9_.@-]+$/i ) ],

  hookFlushTimeoutMs: [ 'OUTPUT_HOOK_FLUSH_TIMEOUT_MS', positiveNumberSchema.default( 5_000 ) ],

  otelEnabled: [ 'OUTPUT_OTEL_ENABLED', z.transform( isStringboolTrue ) ],
  otelFlushTimeoutMs: [ 'OUTPUT_OTEL_FLUSH_TIMEOUT_MS', positiveNumberSchema.default( 5_000 ) ]
};

const loadedVarsCache = new Map();
const warnedVarsCache = new Set();

/**
 * Loads an env var by its map name.
 * Returns the value if loaded correctly.
 * Returns an error message if load failed due to validation.
 * Returns both the default value and error message together if failed but `useDefaultOnError` was set to true.
 *
 * @param {string} name - config name from the env var mapping
 * @param {object} [options]
 * @param {boolean} [options.useDefaultOnError] - Return the schema default, uncached, alongside the error when validation fails
 * @returns {{ value?: unknown, error?: string }}
 */
const loadVar = ( name, { useDefaultOnError = false } = {} ) => {
  if ( !envVarMapping[name] ) {
    throw new ValidationError( `Invalid config "${name}"` );
  }
  if ( loadedVarsCache.has( name ) ) {
    return { value: loadedVarsCache.get( name ) };
  }
  const [ envVarName, schema ] = envVarMapping[name];
  const { data: value, error } = schema.safeParse( process.env[envVarName] );

  if ( !error ) {
    loadedVarsCache.set( name, value );
    return { value };
  }

  if ( useDefaultOnError ) {
    const defaultValue = schema.safeParse( undefined ).data;
    return {
      value: defaultValue,
      error: `Invalid value for environment variable ${envVarName}, using default ${defaultValue}: ${z.prettifyError( error )}`
    };
  }

  return { error: `Invalid value for environment variable ${envVarName}: ${z.prettifyError( error )}` };
};

/**
 * Reads env vars, falling back to the default value of each one that fails validation.
 * A failed validation prints a warning once per config, later reads don't.
 * @param {...string} names - config names from the env var mapping
 * @returns {object} the config values, keyed by config name
 */
export const safeLoadVars = ( ...names ) => names.reduce( ( result, name ) => {
  const { error, value } = loadVar( name, { useDefaultOnError: true } );
  if ( error && !warnedVarsCache.has( name ) ) {
    log.warn( error );
    warnedVarsCache.add( name );
  }
  return Object.assign( result, { [name]: value } );
}, {} );

/**
 * Reads env vars and caches them, later reads return the cached values.
 * Throws if any of them fails validation.
 * @param {...string} names - config names from the env var mapping
 * @returns {object} the config values, keyed by config name
 */
export const loadVars = ( ...names ) => names.reduce( ( result, name ) => {
  const { error, value } = loadVar( name );
  if ( error ) {
    throw new ValidationError( error );
  }
  return Object.assign( result, { [name]: value } );
}, {} );

/**
 * Validates and caches every config at once, reporting every invalid env var in one error.
 * @returns {object} every config value, keyed by config name
 */
export const loadAllVars = () => {
  const errors = Object.keys( envVarMapping ).map( name => loadVar( name ).error ).filter( Boolean );
  if ( errors.length > 0 ) {
    throw new ValidationError( errors.join( '\n' ) );
  }
  return Object.fromEntries( loadedVarsCache );
};

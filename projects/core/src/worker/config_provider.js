import * as z from 'zod';
import { isStringboolTrue, convertDurationToMs, durationPattern } from '#helpers/string';
import { workerTunerEnvSchema } from './configs_tuner_schema.js';
import { ValidationError } from '#errors';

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
  - TEMPORAL_MAX_CONCURRENT_WORKFLOW_TASK_EXECUTIONS: workflow tasks are short state transitions, so this is rarely the throughput limit.
    Left unset so @temporalio/worker applies its default of 40, reported as workflowTaskSlots by the 'Worker sizing' log.
  - TEMPORAL_MAX_CACHED_WORKFLOWS: sticky workflow LRU cache. Left unset so @temporalio/worker sizes it from the isolate heap limit,
    assuming roughly 600 cached workflows per GB. Set it when payloads are heavier; the 'Worker sizing' log reports the resolved value.
  - TEMPORAL_WORKFLOW_THREAD_POOL_SIZE: each thread is a V8 isolate and NODE_OPTIONS heap caps apply per isolate, so it multiplies the heap
    the process can commit. Left unset so @temporalio/worker picks 1 with reuseV8Context, 2 without.
  - TEMPORAL_MAX_CONCURRENT_*_TASK_POLLS: how aggressively the worker pulls tasks from Temporal.
  - TEMPORAL_WORKER_TUNER: JSON-encoded Temporal worker tuner options, replacing the concurrent task execution limits.
  - TEMPORAL_SHUTDOWN_GRACE_TIME: when in-flight activities are asked to cancel during the drain.
  - TEMPORAL_SHUTDOWN_FORCE_TIME: when the drain gives up. The worst case shutdown is this plus OUTPUT_HOOK_FLUSH_TIMEOUT_MS,
    which must fit the window the platform allows before SIGKILL (30s by default on Render and Kubernetes).
  - OUTPUT_HOOK_FLUSH_TIMEOUT_MS: how long pending hook callbacks are awaited after the drain, before exiting anyway.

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

  hookFlushTimeoutMs: [ 'OUTPUT_HOOK_FLUSH_TIMEOUT_MS', positiveNumberSchema.default( 5_000 ) ]
};

const loadedVarsCache = new Map();

/**
 * Validates and caches the given configs on first read, later reads return the cached values.
 * @param {...string} names - config names from the env var mapping
 * @returns {object} the config values, keyed by config name
 */
export const loadVars = ( ...names ) => {
  const result = {};
  for ( const name of names ) {
    if ( loadedVarsCache.has( name ) ) {
      result[name] = loadedVarsCache.get( name );
      continue;
    }

    const entry = envVarMapping[name];
    if ( !entry ) {
      throw new ValidationError( `Invalid config "${name}"` );
    }

    const [ envVarName, schema ] = entry;
    const { data: value, error } = schema.safeParse( process.env[envVarName] );
    if ( error ) {
      throw new ValidationError( `Invalid value for environment variable ${envVarName}: ${z.prettifyError( error )}` );
    }
    loadedVarsCache.set( name, value );
    result[name] = value;
  }
  return result;
};

/**
 * Validates and caches every config at once, reporting every invalid env var in one error.
 * @returns {object} every config value, keyed by config name
 */
export const loadAllVars = () => {
  const errors = [];
  for ( const [ name, [ envVarName, schema ] ] of Object.entries( envVarMapping ) ) {
    if ( !loadedVarsCache.has( name ) ) {
      const { data: value, error } = schema.safeParse( process.env[envVarName] );
      if ( error ) {
        errors.push( `Invalid value for environment variable ${envVarName}: ${z.prettifyError( error )}` );
      } else {
        loadedVarsCache.set( name, value );
      }
    }
  }

  if ( errors.length > 0 ) {
    throw new ValidationError( errors.join( '\n' ) );
  }

  return Object.fromEntries( loadedVarsCache );
};

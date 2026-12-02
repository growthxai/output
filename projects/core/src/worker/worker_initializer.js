import { loadVars } from './config_provider.js';
import { createChildLogger } from '#logger';
import { Worker } from '@temporalio/worker';
import { ActivityExecutionInterceptor } from './interceptors/activity.js';
import { sinks } from './sinks.js';
import { getInstrumentation } from './otel/index.js';

const log = createChildLogger( 'Worker' );

/**
 * Creates the Temporal worker from the pre-built workflow bundle, on the catalog task queue.
 * Unset concurrency, cache and thread pool options are omitted so @temporalio/worker applies its own defaults.
 *
 * @param {object} options
 * @param {import('@temporalio/worker').NativeConnection} options.connection
 * @param {import('@temporalio/worker').WorkflowBundleWithSourceMap} options.workflowBundle
 * @param {object} options.activities
 * @param {object} options.sinks
 * @param {object[]} options.workflows
 * @returns {Promise<import('@temporalio/worker').Worker>}
 */
export const createWorker = ( { connection, workflowBundle, activities, workflows } ) => {
  const vars = loadVars(
    'activityHeartbeatEnabled',
    'activityHeartbeatIntervalMs',
    'catalogId',
    'temporalNamespace',
    'workerMaxCachedWorkflows',
    'workerMaxConcurrentActivityTaskExecutions',
    'workerMaxConcurrentActivityTaskPolls',
    'workerMaxConcurrentWorkflowTaskExecutions',
    'workerMaxConcurrentWorkflowTaskPolls',
    'workerShutdownForceTimeMs',
    'workerShutdownGraceTimeMs',
    'workerThreadPoolSize',
    'workerTuner'
  );

  const {
    activityHeartbeatEnabled: useHeartbeat,
    activityHeartbeatIntervalMs: heartbeatMs,
    catalogId: taskQueue,
    temporalNamespace: namespace,
    workerMaxCachedWorkflows: maxCachedWorkflows,
    workerMaxConcurrentActivityTaskExecutions: maxConcurrentActivityTaskExecutions,
    workerMaxConcurrentActivityTaskPolls: maxConcurrentActivityTaskPolls,
    workerMaxConcurrentWorkflowTaskExecutions: maxConcurrentWorkflowTaskExecutions,
    workerMaxConcurrentWorkflowTaskPolls: maxConcurrentWorkflowTaskPolls,
    workerShutdownForceTimeMs: shutdownForceTimeMs,
    workerShutdownGraceTimeMs: shutdownGraceTimeMs,
    workerThreadPoolSize: workflowThreadPoolSize,
    workerTuner
  } = vars;

  if ( workerTuner ) {
    log.info( 'Using worker tuner options', { ...workerTuner } );
  }

  if ( shutdownForceTimeMs <= shutdownGraceTimeMs ) {
    log.warn( 'Temporal shutdown force time is not bigger than its grace time, so activities have no window to react to cancellation', {
      shutdownForceTimeMs,
      shutdownGraceTimeMs
    } );
  }

  const otel = getInstrumentation();

  return Worker.create( {
    connection,
    namespace,
    taskQueue,
    workflowBundle,
    activities,
    sinks: {
      ...sinks,
      ...otel.sinks
    },
    interceptors: {
      activity: [
        ...otel.interceptors.activity,
        () => ( {
          inbound: new ActivityExecutionInterceptor( { activities, workflows, useHeartbeat, heartbeatMs } )
        } )
      ]
    },

    // tuner isn't compatible with concurrent task executions configs
    ...( workerTuner ? {
      tuner: workerTuner
    } : {
      ...( maxConcurrentWorkflowTaskExecutions !== undefined && { maxConcurrentWorkflowTaskExecutions } ),
      maxConcurrentActivityTaskExecutions
    } ),
    ...( maxCachedWorkflows !== undefined && { maxCachedWorkflows } ),
    maxConcurrentActivityTaskPolls,
    maxConcurrentWorkflowTaskPolls,
    // Omitted when unset so @temporalio/worker applies its own default, which depends on reuseV8Context.
    ...( workflowThreadPoolSize !== undefined && { workflowThreadPoolSize } ),
    shutdownForceTime: shutdownForceTimeMs,
    shutdownGraceTime: shutdownGraceTimeMs
  } );
};

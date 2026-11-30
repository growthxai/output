import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { bundleWorkflowCode } from '@temporalio/worker';
import { webpackConfigHook } from './bundler_options.js';
import { flushTemporalLogs, getTemporalLogger } from './temporal_logger.js';

const workflowInterceptorModules = [ join( dirname( fileURLToPath( import.meta.url ) ), 'interceptors/workflow.js' ) ];

/**
 * Bundles the workflow code with the same options Worker.create uses when it bundles itself.
 *
 * The bundler logs through the Temporal runtime logger, which buffers forwarded entries for at least 100ms.
 * The buffer is flushed once bundling settles, so the webpack output prints in place and is not lost on a fast exit.
 *
 * @param {string} workflowsPath - Generated workflows entrypoint
 * @returns {Promise<import('@temporalio/worker').WorkflowBundleWithSourceMap>}
 */
export const bundleWorkflows = async workflowsPath => {
  try {
    return await bundleWorkflowCode( {
      workflowsPath,
      workflowInterceptorModules,
      webpackConfigHook,
      logger: getTemporalLogger()
    } );
  } finally {
    flushTemporalLogs();
  }
};

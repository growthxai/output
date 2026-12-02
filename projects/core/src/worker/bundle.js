import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { bundleWorkflowCode } from '@temporalio/worker';
import { findPackageRoot, isPathDescendentFromNodeModules, packageExposesWorkflows } from './loader/tools.js';
import { flushTemporalLogs, getTemporalLogger } from './temporal_logger.js';
import { getInstrumentation } from './otel/index.js';

const workerDir = dirname( fileURLToPath( import.meta.url ) );
const interfaceDir = join( workerDir, '..', 'interface' );
const workflowInterceptor = join( workerDir, 'interceptors/workflow.js' );
const generatedModulesDir = join( workerDir, 'generated_modules' );
const workflowsPath = join( generatedModulesDir, 'workflows_entrypoint.js' );
const packagesWithWorkflowsMap = new Map();

/**
 * Skip loaders for most of `node_modules`, except packages that expose workflows.
 */
const excludeUnlessPackageExposeWorkflows = resource => {
  // internal parts: exclude
  if ( resource.startsWith( workerDir ) || resource.startsWith( interfaceDir ) ) {
    return true;
  }
  // not node_modules/: include
  if ( !isPathDescendentFromNodeModules( resource ) ) {
    return false;
  }

  const rootPath = findPackageRoot( resource );
  if ( !rootPath ) {
    return true;
  }

  if ( !packagesWithWorkflowsMap.has( rootPath ) ) {
    packagesWithWorkflowsMap.set( rootPath, packageExposesWorkflows( join( rootPath, 'package.json' ) ) );
  }

  return !packagesWithWorkflowsMap.get( rootPath );
};

const configureWebpack = ( config, { entrypoint, activityOptions, workflowOptions } ) => {
  config.resolve = config.resolve ?? {};
  config.resolve.conditionNames = config.resolve.conditionNames ?? [ 'import', 'module', 'webpack', 'default' ];

  config.module = config.module ?? { };
  config.module.rules = config.module.rules ?? [];

  // Validation loader (runs first)
  config.module.rules.push( {
    test: /\.js$/,
    exclude: excludeUnlessPackageExposeWorkflows,
    enforce: 'pre',
    use: {
      loader: join( workerDir, './webpack_loaders/workflow_validator/index.mjs' )
    }
  } );
  // Use AST-based loader for rewriting steps/workflows
  config.module.rules.push( {
    test: /\.js$/,
    exclude: excludeUnlessPackageExposeWorkflows,
    use: {
      loader: join( workerDir, './webpack_loaders/workflow_rewriter/index.mjs' )
    }
  } );
  // Webpack and Temporal require these modules to exist on disk, so this bundle's generated sources replace the placeholders' content
  const generatedModules = {
    [workflowsPath]: entrypoint,
    [join( generatedModulesDir, 'activity_options.js' )]: activityOptions,
    [join( generatedModulesDir, 'workflow_options.js' )]: workflowOptions
  };
  for ( const [ resource, content ] of Object.entries( generatedModules ) ) {
    config.module.rules.push( {
      resource,
      use: {
        loader: join( workerDir, './webpack_loaders/generated_module/index.mjs' ),
        options: { content }
      }
    } );
  }
  return config;
};

/**
 * Bundles the workflow code with the same options Worker.create uses when it bundles itself.
 *
 * The bundler logs through the Temporal runtime logger, which buffers forwarded entries for at least 100ms.
 * The buffer is flushed once bundling settles, so the webpack output prints in place and is not lost on a fast exit.
 *
 * When OpenTelemetry is enabled, Temporal's workflow interceptors are bundled too, so toggling it changes the bundle and its build ID.
 *
 * @param {object} generatedModules - Source code of the modules generated for this bundle
 * @param {string} generatedModules.entrypoint - Workflows entrypoint
 * @param {string} generatedModules.activityOptions - Activity option overrides, by activity name
 * @param {string} generatedModules.workflowOptions - Workflow options, by workflow name and alias
 * @returns {Promise<import('@temporalio/worker').WorkflowBundleWithSourceMap>}
 */
export const bundleWorkflows = async generatedModules => {
  try {
    const otel = getInstrumentation();

    return await bundleWorkflowCode( {
      workflowsPath,
      // Order matters!: OTEL is the first interceptor so it runs outermost, and its spans record the errors our interceptors throw
      workflowInterceptorModules: [ ...otel.interceptors.workflow, workflowInterceptor ],
      webpackConfigHook: config => configureWebpack( config, generatedModules ),
      logger: getTemporalLogger()
    } );
  } finally {
    flushTemporalLogs();
  }
};

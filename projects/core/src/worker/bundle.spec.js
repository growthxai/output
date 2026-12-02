import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const { bundleWorkflowCodeMock, flushTemporalLogsMock, instrumentation, runtimeLogger } = vi.hoisted( () => ( {
  bundleWorkflowCodeMock: vi.fn(),
  flushTemporalLogsMock: vi.fn(),
  instrumentation: {},
  runtimeLogger: { log: () => {} }
} ) );

vi.mock( '@temporalio/worker', () => ( { bundleWorkflowCode: bundleWorkflowCodeMock } ) );
vi.mock( './temporal_logger.js', () => ( { flushTemporalLogs: flushTemporalLogsMock, getTemporalLogger: () => runtimeLogger } ) );
vi.mock( './otel/index.js', () => ( { getInstrumentation: () => instrumentation } ) );

import { bundleWorkflows } from './bundle.js';

const __dirname = dirname( fileURLToPath( import.meta.url ) );
const workflowInterceptorPath = join( __dirname, 'interceptors/workflow.js' );
const generatedModulesDir = join( __dirname, 'generated_modules' );
const workflowsPath = join( generatedModulesDir, 'workflows_entrypoint.js' );
const activityOptionsPath = join( generatedModulesDir, 'activity_options.js' );
const workflowOptionsPath = join( generatedModulesDir, 'workflow_options.js' );
const generatedModuleLoaderPath = join( __dirname, './webpack_loaders/generated_module/index.mjs' );
const generatedModules = {
  entrypoint: 'export { default as $catalog } from \'/fake/catalog/workflow.js\';',
  activityOptions: 'export default { "A#act": { "retry": { "maximumAttempts": 3 } } };',
  workflowOptions: 'export default { "A": { "disableTrace": false } };'
};
const TEMP_BASE = join( process.cwd(), 'projects/core/temp_test_bundle' );

const buildWebpackConfig = async modules => {
  await bundleWorkflows( modules );
  const { webpackConfigHook } = bundleWorkflowCodeMock.mock.calls.at( -1 )[0];
  return webpackConfigHook( {} );
};

const findContent = ( config, resource ) => config.module.rules.find( rule => rule.resource === resource ).use.options.content;

describe( 'worker/bundle', () => {
  beforeEach( () => {
    vi.clearAllMocks();
    bundleWorkflowCodeMock.mockResolvedValue( { code: 'bundle-code' } );
    instrumentation.interceptors = { activity: [], workflow: [] };
  } );

  it( 'bundles the placeholder entrypoint with the workflow interceptor, webpack hook and Temporal runtime logger', async () => {
    await bundleWorkflows( generatedModules );

    expect( bundleWorkflowCodeMock ).toHaveBeenCalledWith( {
      workflowsPath,
      workflowInterceptorModules: [ workflowInterceptorPath ],
      webpackConfigHook: expect.any( Function ),
      logger: runtimeLogger
    } );
  } );

  it( 'bundles the instrumentation workflow interceptors before ours, so they run outermost', async () => {
    instrumentation.interceptors.workflow = [ '/otel/workflow-interceptors.js' ];

    await bundleWorkflows( generatedModules );

    const { workflowInterceptorModules } = bundleWorkflowCodeMock.mock.calls[0][0];
    expect( workflowInterceptorModules ).toEqual( [ '/otel/workflow-interceptors.js', workflowInterceptorPath ] );
  } );

  it( 'serves each generated module in place of its placeholder', async () => {
    const config = await buildWebpackConfig( generatedModules );

    expect( config.module.rules ).toEqual( expect.arrayContaining( [
      { resource: workflowsPath, use: { loader: generatedModuleLoaderPath, options: { content: generatedModules.entrypoint } } },
      { resource: activityOptionsPath, use: { loader: generatedModuleLoaderPath, options: { content: generatedModules.activityOptions } } },
      { resource: workflowOptionsPath, use: { loader: generatedModuleLoaderPath, options: { content: generatedModules.workflowOptions } } }
    ] ) );
  } );

  it( 'gives each bundle its own generated modules', async () => {
    const configA = await buildWebpackConfig( { entrypoint: 'a-entry', activityOptions: 'a-activities', workflowOptions: 'a-workflows' } );
    const configB = await buildWebpackConfig( { entrypoint: 'b-entry', activityOptions: 'b-activities', workflowOptions: 'b-workflows' } );

    expect( findContent( configA, workflowsPath ) ).toBe( 'a-entry' );
    expect( findContent( configA, activityOptionsPath ) ).toBe( 'a-activities' );
    expect( findContent( configA, workflowOptionsPath ) ).toBe( 'a-workflows' );
    expect( findContent( configB, workflowsPath ) ).toBe( 'b-entry' );
    expect( findContent( configB, activityOptionsPath ) ).toBe( 'b-activities' );
    expect( findContent( configB, workflowOptionsPath ) ).toBe( 'b-workflows' );
  } );

  it( 'returns the bundle and flushes the buffered Temporal logs after bundling', async () => {
    await expect( bundleWorkflows( generatedModules ) ).resolves.toEqual( { code: 'bundle-code' } );

    expect( flushTemporalLogsMock ).toHaveBeenCalledOnce();
    expect( bundleWorkflowCodeMock.mock.invocationCallOrder[0] ).toBeLessThan( flushTemporalLogsMock.mock.invocationCallOrder[0] );
  } );

  it( 'rejects and still flushes the buffered Temporal logs when the bundler fails', async () => {
    bundleWorkflowCodeMock.mockRejectedValue( new Error( 'node:fs is not allowed' ) );

    await expect( bundleWorkflows( generatedModules ) ).rejects.toThrow( 'node:fs is not allowed' );

    expect( flushTemporalLogsMock ).toHaveBeenCalledOnce();
  } );

  describe( 'webpack hook loader excludes', () => {
    afterEach( () => {
      rmSync( TEMP_BASE, { recursive: true, force: true } );
    } );

    const buildExcludes = async () => {
      const config = await buildWebpackConfig( generatedModules );
      return config.module.rules.filter( rule => rule.exclude ).map( rule => rule.exclude );
    };

    const writePackageResource = ( packagePath, pkgJson ) => {
      const resource = join( packagePath, 'lib', 'index.js' );
      mkdirSync( dirname( resource ), { recursive: true } );
      writeFileSync( join( packagePath, 'package.json' ), JSON.stringify( pkgJson ) );
      writeFileSync( resource, 'export const x = 1;\n' );
      return resource;
    };

    it( 'keeps loaders enabled for project files outside node_modules', async () => {
      for ( const exclude of await buildExcludes() ) {
        expect( exclude( join( TEMP_BASE, 'src', 'workflow.js' ) ) ).toBe( false );
      }
    } );

    it( 'excludes worker and interface internals', async () => {
      for ( const exclude of await buildExcludes() ) {
        expect( exclude( join( __dirname, 'loader', 'tools.js' ) ) ).toBe( true );
        expect( exclude( join( __dirname, '..', 'interface', 'index.js' ) ) ).toBe( true );
      }
    } );

    it( 'keeps loaders enabled for packages that expose workflows', async () => {
      const resource = writePackageResource(
        join( TEMP_BASE, 'node_modules', '@acme', 'catalog' ),
        { name: '@acme/catalog', outputai: { workflows: { expose: true } } }
      );

      for ( const exclude of await buildExcludes() ) {
        expect( exclude( resource ) ).toBe( false );
      }
    } );

    it( 'excludes packages that do not expose workflows', async () => {
      const resource = writePackageResource(
        join( TEMP_BASE, 'node_modules', 'plain_lib' ),
        { name: 'plain_lib', dependencies: { '@outputai/core': '1.0.0' } }
      );

      for ( const exclude of await buildExcludes() ) {
        expect( exclude( resource ) ).toBe( true );
      }
    } );
  } );
} );

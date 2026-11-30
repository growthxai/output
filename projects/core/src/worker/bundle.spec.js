import { describe, it, expect, vi, beforeEach } from 'vitest';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const { bundleWorkflowCodeMock, flushLogsMock, runtimeLogger } = vi.hoisted( () => ( {
  bundleWorkflowCodeMock: vi.fn(),
  flushLogsMock: vi.fn(),
  runtimeLogger: { log: () => {} }
} ) );

vi.mock( '@temporalio/worker', () => ( {
  bundleWorkflowCode: bundleWorkflowCodeMock,
  Runtime: { instance: () => ( { logger: runtimeLogger, flushLogs: flushLogsMock } ) }
} ) );
vi.mock( './bundler_options.js', () => ( { webpackConfigHook: vi.fn() } ) );

import { webpackConfigHook } from './bundler_options.js';
import { bundleWorkflows } from './bundle.js';

const workflowInterceptorPath = join( dirname( fileURLToPath( import.meta.url ) ), 'interceptors/workflow.js' );

describe( 'worker/bundle', () => {
  beforeEach( () => {
    vi.clearAllMocks();
    bundleWorkflowCodeMock.mockResolvedValue( { code: 'bundle-code' } );
  } );

  it( 'bundles the workflows with the workflow interceptor, webpack hook and Temporal runtime logger', async () => {
    await bundleWorkflows( '/fake/workflows/entrypoint.js' );

    expect( bundleWorkflowCodeMock ).toHaveBeenCalledWith( {
      workflowsPath: '/fake/workflows/entrypoint.js',
      workflowInterceptorModules: [ workflowInterceptorPath ],
      webpackConfigHook,
      logger: runtimeLogger
    } );
  } );

  it( 'returns the bundle and flushes the buffered Temporal logs after bundling', async () => {
    await expect( bundleWorkflows( '/fake/workflows/entrypoint.js' ) ).resolves.toEqual( { code: 'bundle-code' } );

    expect( flushLogsMock ).toHaveBeenCalledOnce();
    expect( bundleWorkflowCodeMock.mock.invocationCallOrder[0] ).toBeLessThan( flushLogsMock.mock.invocationCallOrder[0] );
  } );

  it( 'rejects and still flushes the buffered Temporal logs when the bundler fails', async () => {
    bundleWorkflowCodeMock.mockRejectedValue( new Error( 'node:fs is not allowed' ) );

    await expect( bundleWorkflows( '/fake/workflows/entrypoint.js' ) ).rejects.toThrow( 'node:fs is not allowed' );

    expect( flushLogsMock ).toHaveBeenCalledOnce();
  } );
} );

import { beforeEach, describe, expect, it, vi } from 'vitest';

const { activityInterceptorMock, configValues, instrumentation, logMock, sinks, workerCreateMock } = vi.hoisted( () => ( {
  activityInterceptorMock: vi.fn(),
  configValues: {},
  instrumentation: {},
  logMock: { info: vi.fn(), warn: vi.fn() },
  sinks: { name: 'sinks' },
  workerCreateMock: vi.fn()
} ) );

vi.mock( './config_provider.js', () => ( {
  loadVars: ( ...names ) => Object.fromEntries( names.map( name => [ name, configValues[name] ] ) )
} ) );
vi.mock( '#logger', () => ( { createChildLogger: () => logMock } ) );
vi.mock( '@temporalio/worker', () => ( { Worker: { create: workerCreateMock } } ) );
vi.mock( './interceptors/activity.js', () => ( { ActivityExecutionInterceptor: activityInterceptorMock } ) );
vi.mock( './sinks.js', () => ( { sinks } ) );
vi.mock( './otel/index.js', () => ( { getInstrumentation: () => instrumentation } ) );

import { createWorker } from './worker_initializer.js';

const defaultConfigs = {
  activityHeartbeatEnabled: true,
  activityHeartbeatIntervalMs: 120_000,
  catalogId: 'test-catalog',
  temporalNamespace: 'test-namespace',
  workerMaxCachedWorkflows: undefined,
  workerMaxConcurrentActivityTaskExecutions: 40,
  workerMaxConcurrentActivityTaskPolls: 5,
  workerMaxConcurrentWorkflowTaskExecutions: undefined,
  workerMaxConcurrentWorkflowTaskPolls: 5,
  workerShutdownForceTimeMs: 20_000,
  workerShutdownGraceTimeMs: 15_000,
  workerThreadPoolSize: undefined,
  workerTuner: undefined
};

const connection = { name: 'connection' };
const workflowBundle = { code: 'bundle-code' };
const activities = { 'demo#step': () => {} };
const workflows = [ { name: 'demo', path: '/workflows/demo.js' } ];
const worker = { name: 'temporal-worker' };
const tuner = { tunerOptions: { targetMemoryUsage: 0.8, targetCpuUsage: 0.9 } };

const runCreateWorker = async ( overrides = {} ) => {
  Object.assign( configValues, defaultConfigs, overrides );
  await createWorker( { connection, workflowBundle, activities, workflows } );
  return workerCreateMock.mock.calls[0][0];
};

describe( 'worker/worker_initializer', () => {
  beforeEach( () => {
    vi.clearAllMocks();
    workerCreateMock.mockResolvedValue( worker );
    Object.assign( instrumentation, { interceptors: { activity: [], workflow: [] }, sinks: {} } );
  } );

  it( 'returns the created worker', async () => {
    Object.assign( configValues, defaultConfigs );

    await expect( createWorker( { connection, workflowBundle, activities, workflows } ) ).resolves.toBe( worker );
  } );

  it( 'creates the worker from the bundle on the catalog task queue, omitting the options deferred to @temporalio/worker', async () => {
    const options = await runCreateWorker();

    expect( options ).toStrictEqual( {
      connection,
      namespace: 'test-namespace',
      taskQueue: 'test-catalog',
      workflowBundle,
      activities,
      sinks,
      interceptors: { activity: [ expect.any( Function ) ] },
      maxConcurrentActivityTaskExecutions: 40,
      maxConcurrentActivityTaskPolls: 5,
      maxConcurrentWorkflowTaskPolls: 5,
      shutdownForceTime: 20_000,
      shutdownGraceTime: 15_000
    } );
  } );

  it( 'forwards every option when set', async () => {
    const options = await runCreateWorker( {
      workerMaxConcurrentWorkflowTaskExecutions: 200,
      workerMaxCachedWorkflows: 1000,
      workerThreadPoolSize: 2,
      workerShutdownForceTimeMs: 30_000,
      workerShutdownGraceTimeMs: 10_000
    } );

    expect( options ).toMatchObject( {
      maxConcurrentWorkflowTaskExecutions: 200,
      maxConcurrentActivityTaskExecutions: 40,
      maxCachedWorkflows: 1000,
      workflowThreadPoolSize: 2,
      shutdownForceTime: 30_000,
      shutdownGraceTime: 10_000
    } );
  } );

  it.each( [
    [ 'enabled', true, 120_000 ],
    [ 'disabled', false, 60_000 ]
  ] )( 'builds the activity interceptor with the heartbeat %s', async ( _, activityHeartbeatEnabled, activityHeartbeatIntervalMs ) => {
    const options = await runCreateWorker( { activityHeartbeatEnabled, activityHeartbeatIntervalMs } );

    options.interceptors.activity[0]();

    expect( activityInterceptorMock ).toHaveBeenCalledWith( {
      activities,
      workflows,
      useHeartbeat: activityHeartbeatEnabled,
      heartbeatMs: activityHeartbeatIntervalMs
    } );
  } );

  it( 'adds the instrumentation sinks, and its activity interceptors before ours so they run outermost', async () => {
    const otelInterceptor = () => ( {} );
    Object.assign( instrumentation, { interceptors: { activity: [ otelInterceptor ], workflow: [] }, sinks: { exporter: { name: 'exporter' } } } );

    const options = await runCreateWorker();

    expect( options.sinks ).toStrictEqual( { name: 'sinks', exporter: { name: 'exporter' } } );
    expect( options.interceptors.activity ).toStrictEqual( [ otelInterceptor, expect.any( Function ) ] );
  } );

  it( 'does not log tuner options when no tuner is configured', async () => {
    await runCreateWorker();

    expect( logMock.info ).not.toHaveBeenCalled();
  } );

  describe( 'with a worker tuner', () => {
    it( 'passes the tuner instead of the incompatible execution concurrency options', async () => {
      const options = await runCreateWorker( { workerTuner: tuner, workerMaxConcurrentWorkflowTaskExecutions: 200 } );

      expect( options.tuner ).toBe( tuner );
      expect( options ).not.toHaveProperty( 'maxConcurrentWorkflowTaskExecutions' );
      expect( options ).not.toHaveProperty( 'maxConcurrentActivityTaskExecutions' );
    } );

    it( 'still applies the options the tuner does not replace', async () => {
      const options = await runCreateWorker( { workerTuner: tuner, workerMaxCachedWorkflows: 1000, workerThreadPoolSize: 2 } );

      expect( options ).toMatchObject( {
        tuner,
        maxCachedWorkflows: 1000,
        maxConcurrentActivityTaskPolls: 5,
        maxConcurrentWorkflowTaskPolls: 5,
        workflowThreadPoolSize: 2,
        shutdownForceTime: 20_000,
        shutdownGraceTime: 15_000
      } );
    } );

    it( 'logs the tuner options', async () => {
      await runCreateWorker( { workerTuner: tuner } );

      expect( logMock.info ).toHaveBeenCalledWith( 'Using worker tuner options', tuner );
    } );
  } );

  describe( 'shutdown times', () => {
    it.each( [
      [ 'equal to', 15_000, 15_000 ],
      [ 'smaller than', 10_000, 15_000 ]
    ] )( 'warns when the force time is %s the grace time', async ( _, workerShutdownForceTimeMs, workerShutdownGraceTimeMs ) => {
      await runCreateWorker( { workerShutdownForceTimeMs, workerShutdownGraceTimeMs } );

      expect( logMock.warn ).toHaveBeenCalledOnce();
      expect( logMock.warn ).toHaveBeenCalledWith(
        expect.stringContaining( 'force time is not bigger than its grace time' ),
        { shutdownForceTimeMs: workerShutdownForceTimeMs, shutdownGraceTimeMs: workerShutdownGraceTimeMs }
      );
    } );

    it( 'does not warn when the force time is bigger than the grace time', async () => {
      await runCreateWorker();

      expect( logMock.warn ).not.toHaveBeenCalled();
    } );
  } );
} );

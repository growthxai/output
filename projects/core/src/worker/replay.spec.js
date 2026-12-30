import { beforeAll, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { DefaultLogger, Runtime, Worker } from '@temporalio/worker';
import { bundleWorkflows } from './bundle.js';
import { loadActivities } from './loader/activities.js';
import { loadWorkflows } from './loader/workflows.js';
import { InstrumentationInterface } from './otel/interface.js';
import { createOtelInterface } from './otel/setup.js';
import { sinks } from './sinks.js';

const { state } = vi.hoisted( () => ( { state: { instrumentation: null } } ) );

vi.mock( './temporal_logger.js', () => {
  const ignore = () => {};
  return {
    flushTemporalLogs: ignore,
    getTemporalLogger: () => ( { log: ignore, trace: ignore, debug: ignore, info: ignore, warn: ignore, error: ignore } )
  };
} );
vi.mock( './otel/index.js', () => ( { getInstrumentation: () => state.instrumentation } ) );

const fixtureDir = fileURLToPath( new URL( '../../test/fixtures/replay/', import.meta.url ) );
const readHistories = name => JSON.parse( readFileSync( `${fixtureDir}/histories/${name}.json`, 'utf-8' ) );

const replayHistories = async ( { bundle, instrumentation }, histories ) => {
  const results = [];
  const options = { workflowBundle: bundle, sinks: { ...sinks, ...instrumentation.sinks } };
  for await ( const { workflowId, error } of Worker.runReplayHistories( options, histories ) ) {
    results.push( { workflowId, error } );
  }
  return results;
};

describe( 'worker/replay', () => {
  const workers = {};

  beforeAll( async () => {
    Runtime.install( { logger: new DefaultLogger( 'WARN' ) } );
    const workflowsDir = `${fixtureDir}/workflows`;
    const { workflows, entrypoint, options: workflowOptions } = await loadWorkflows( workflowsDir );
    const { options: activityOptions } = await loadActivities( workflowsDir, workflows );

    for ( const [ name, instrumentation ] of [ [ 'otelOff', new InstrumentationInterface() ], [ 'otelOn', createOtelInterface() ] ] ) {
      state.instrumentation = instrumentation;
      workers[name] = { instrumentation, bundle: await bundleWorkflows( { entrypoint, activityOptions, workflowOptions } ) };
    }
    vi.spyOn( workers.otelOn.instrumentation.sinks.exporter.export, 'fn' );
  }, 60_000 );

  it( 'bundles Temporal\'s OpenTelemetry workflow interceptors only when OpenTelemetry is on', () => {
    expect( workers.otelOn.bundle.code ).toContain( 'OpenTelemetryInboundInterceptor' );
    expect( workers.otelOff.bundle.code ).not.toContain( 'OpenTelemetryInboundInterceptor' );
  } );

  it( 'replays serial eval histories recorded before concurrent evaluation', async () => {
    // Recorded on the pre-patch worker with a cached result and a second run with a terminal evaluator error.
    const histories = readHistories( 'eval_serial' );
    const results = await replayHistories( workers.otelOff, histories );
    expect( results ).toEqual( histories.map( ( { workflowId } ) => ( { workflowId, error: undefined } ) ) );
  }, 30_000 );

  it.each( [
    [ 'without OpenTelemetry', 'otel_off', 'otelOff' ],
    [ 'without OpenTelemetry, after turning it on', 'otel_off', 'otelOn' ],
    [ 'with OpenTelemetry', 'otel_on', 'otelOn' ],
    [ 'with OpenTelemetry, after turning it off', 'otel_on', 'otelOff' ]
  ] )( 'replays histories recorded %s, without exporting their workflow spans again', async ( _, historiesName, workerName ) => {
    const histories = readHistories( historiesName );

    const results = await replayHistories( workers[workerName], histories );

    expect( results ).toEqual( histories.map( ( { workflowId } ) => ( { workflowId, error: undefined } ) ) );
    expect( workers.otelOn.instrumentation.sinks.exporter.export.fn ).not.toHaveBeenCalled();
  }, 30_000 );
} );

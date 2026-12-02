/**
 * Records the histories replayed by src/worker/replay.spec.js: runs replay_parent to completion, then saves the histories of all its runs and child workflows.
 *
 * Needs Temporal and a worker serving ./workflows on the replay_fixture task queue, with OUTPUT_OTEL_ENABLED=true when recording otel_on. From projects/core:
 *   OUTPUT_CATALOG_ID=replay_fixture node src/worker/index.js "$PWD/test/fixtures/replay/workflows"
 *   node test/fixtures/replay/record_histories.js <otel_off|otel_on>
 *
 * Keep OUTPUT_TRACE_LOCAL_ON and OUTPUT_TRACE_REMOTE_ON unset on the worker: the histories are committed, and with tracing on the workflow memo records the trace destinations, such as local paths or the S3 bucket.
 */
import { writeFileSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import { Client, Connection } from '@temporalio/client';
import { historyToJSON } from '@temporalio/common/lib/proto-utils.js';

const names = [ 'otel_off', 'otel_on' ];
const [ name ] = process.argv.slice( 2 );
if ( !names.includes( name ) ) {
  throw new Error( `Usage: record_histories.js <${names.join( '|' )}>` );
}

const connection = await Connection.connect( { address: process.env.TEMPORAL_ADDRESS ?? 'localhost:7233' } );
const client = new Client( { connection, namespace: process.env.TEMPORAL_NAMESPACE ?? 'default' } );
const rootWorkflowId = `replay-${name}-${Date.now()}`;

await client.workflow.execute( 'replay_parent', { taskQueue: 'replay_fixture', workflowId: rootWorkflowId, args: [ { round: 0 } ] } );

// Two parent runs, split by the continue-as-new, and one child each
const query = `RootWorkflowId = '${rootWorkflowId}'`;
const expectedCount = 4;
for ( const attempt of Array( 60 ).keys() ) {
  if ( ( await client.workflow.count( query ) ).count >= expectedCount ) {
    break;
  }
  if ( attempt === 59 ) {
    throw new Error( `Visibility did not list ${expectedCount} executions for ${rootWorkflowId}` );
  }
  await delay( 500 );
}

const histories = [];
for await ( const { workflowId, history } of client.workflow.list( { query } ).intoHistories() ) {
  histories.push( { workflowId, history: JSON.parse( historyToJSON( history ) ) } );
}
histories.sort( ( a, b ) => a.history.events[0].eventTime.localeCompare( b.history.events[0].eventTime ) );

writeFileSync( new URL( `./histories/${name}.json`, import.meta.url ), `${JSON.stringify( histories, undefined, 2 )}\n` );
await connection.close();

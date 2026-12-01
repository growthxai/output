import { describe, it, expect, vi } from 'vitest';

vi.mock( './temporal_logger.js', () => {
  const ignore = () => {};
  return {
    flushTemporalLogs: ignore,
    getTemporalLogger: () => ( { log: ignore, trace: ignore, debug: ignore, info: ignore, warn: ignore, error: ignore } )
  };
} );

import { bundleWorkflows } from './bundle.js';

const buildGeneratedModules = id => ( {
  entrypoint: `export async function ${id}Workflow() { return '${id}-workflow-marker'; }`,
  activityOptions: `export default { "${id}Workflow#step": { "retry": { "initialInterval": "${id}-activity-marker" } } };`,
  workflowOptions: `export default { "${id}Workflow": { "disableTrace": false, "marker": "${id}-workflow-options-marker" } };`
} );

describe( 'worker/bundle generated modules', () => {
  it( 'bundles only the generated modules of each concurrent build', async () => {
    const [ a, b ] = await Promise.all( [ bundleWorkflows( buildGeneratedModules( 'a' ) ), bundleWorkflows( buildGeneratedModules( 'b' ) ) ] );

    for ( const marker of [ 'a-workflow-marker', 'a-activity-marker', 'a-workflow-options-marker' ] ) {
      expect( a.code ).toContain( marker );
      expect( b.code ).not.toContain( marker );
    }
    for ( const marker of [ 'b-workflow-marker', 'b-activity-marker', 'b-workflow-options-marker' ] ) {
      expect( b.code ).toContain( marker );
      expect( a.code ).not.toContain( marker );
    }
  }, 30_000 );

  it( 'produces byte-identical code when rebuilding the same generated modules', async () => {
    const first = await bundleWorkflows( buildGeneratedModules( 'a' ) );
    const second = await bundleWorkflows( buildGeneratedModules( 'a' ) );

    expect( second.code ).toBe( first.code );
  }, 30_000 );
} );

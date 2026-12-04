import { describe, it, expect, vi, beforeAll } from 'vitest';
import { fileURLToPath } from 'node:url';
import { ACTIVITY_GET_TRACE_DESTINATIONS, ACTIVITY_SEND_HTTP_REQUEST } from '#consts';
import { loadWorkflows } from '../loader/workflows.js';
import { loadActivities } from '../loader/activities.js';
import { createCatalog } from './index.js';

vi.mock( '#logger', () => ( { createChildLogger: () => ( { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } ) } ) );

// createCatalog matches activities by the keys loadActivities builds, so this runs the real loaders on a fixture project.
const projectDir = fileURLToPath( new URL( './fixtures/catalog_project', import.meta.url ) );

describe( 'createCatalog from the loaded project', () => {
  const state = { catalog: null };

  beforeAll( async () => {
    const { workflows } = await loadWorkflows( projectDir );
    const { activities } = await loadActivities( projectDir, workflows );
    state.catalog = createCatalog( { workflows, activities } );
  } );

  const findWorkflow = name => state.catalog.workflows.find( w => w.name === name );

  it( 'lists every loaded workflow, sorted by name', () => {
    expect( state.catalog.workflows.map( w => w.name ) ).toEqual( [ 'blog_writer', 'zendesk_sync' ] );
  } );

  it( 'lists each workflow\'s own steps and the shared steps, sorted by name', () => {
    expect( findWorkflow( 'blog_writer' ).activities.map( a => a.name ) ).toEqual( [ 'draftPost', 'notifyTeam', 'publishPost' ] );
    expect( findWorkflow( 'zendesk_sync' ).activities.map( a => a.name ) ).toEqual( [ 'fetchTickets', 'notifyTeam' ] );
  } );

  it( 'publishes each step\'s description and schemas', () => {
    expect( findWorkflow( 'zendesk_sync' ).activities[0] ).toMatchObject( {
      name: 'fetchTickets',
      description: 'Fetches tickets updated since a date',
      inputSchema: { type: 'string' },
      outputSchema: { type: 'array', items: { type: 'string' } }
    } );
  } );

  it( 'leaves the internal activities out of every workflow', () => {
    const internalNames = [ ACTIVITY_SEND_HTTP_REQUEST, ACTIVITY_GET_TRACE_DESTINATIONS ].map( id => id.split( '#' )[1] );
    const listedNames = new Set( state.catalog.workflows.flatMap( w => w.activities.map( a => a.name ) ) );

    expect( internalNames.filter( name => listedNames.has( name ) ) ).toEqual( [] );
  } );
} );

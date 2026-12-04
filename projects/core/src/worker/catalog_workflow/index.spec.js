import { describe, it, expect } from 'vitest';
import { z } from 'zod';

describe( 'createCatalog', () => {
  it( 'builds a Catalog with a CatalogWorkflow entry per workflow, converting the schemas to JSON schema', async () => {
    const { createCatalog } = await import( './index.js' );

    const workflows = [
      {
        name: 'flow1',
        path: '/flows/flow1/workflow.js',
        description: 'desc-flow1',
        inputSchema: z.object( { in: z.literal( 'f1' ) } ),
        outputSchema: z.object( { out: z.literal( 'f1' ) } )
      },
      {
        name: 'flow2',
        path: '/flows/flow2/workflow.js',
        description: 'desc-flow2',
        inputSchema: z.object( { in: z.literal( 'f2' ) } ),
        outputSchema: z.object( { out: z.literal( 'f2' ) } )
      }
    ];

    const catalog = createCatalog( workflows );

    const mapped = catalog.workflows.map( w => ( {
      name: w.name,
      path: w.path,
      description: w.description,
      inputSchema: w.inputSchema,
      outputSchema: w.outputSchema
    } ) );

    expect( mapped ).toEqual( [
      {
        name: 'flow1',
        path: '/flows/flow1/workflow.js',
        description: 'desc-flow1',
        inputSchema: {
          $schema: 'https://json-schema.org/draft/2020-12/schema',
          type: 'object',
          properties: { in: { type: 'string', const: 'f1' } },
          required: [ 'in' ],
          additionalProperties: false
        },
        outputSchema: {
          $schema: 'https://json-schema.org/draft/2020-12/schema',
          type: 'object',
          properties: { out: { type: 'string', const: 'f1' } },
          required: [ 'out' ],
          additionalProperties: false
        }
      },
      {
        name: 'flow2',
        path: '/flows/flow2/workflow.js',
        description: 'desc-flow2',
        inputSchema: {
          $schema: 'https://json-schema.org/draft/2020-12/schema',
          type: 'object',
          properties: { in: { type: 'string', const: 'f2' } },
          required: [ 'in' ],
          additionalProperties: false
        },
        outputSchema: {
          $schema: 'https://json-schema.org/draft/2020-12/schema',
          type: 'object',
          properties: { out: { type: 'string', const: 'f2' } },
          required: [ 'out' ],
          additionalProperties: false
        }
      }
    ] );

    // Original inputs are not mutated
    expect( workflows[0].path ).toBe( '/flows/flow1/workflow.js' );
    expect( workflows[1].path ).toBe( '/flows/flow2/workflow.js' );
  } );

  it( 'publishes workflows without an activities key', async () => {
    const { createCatalog } = await import( './index.js' );

    const catalog = createCatalog( [ { name: 'flow1', path: '/flows/flow1/workflow.js' } ] );

    expect( Object.keys( JSON.parse( JSON.stringify( catalog ) ).workflows[0] ) ).not.toContain( 'activities' );
  } );

  it( 'includes aliases in catalog workflow entries', async () => {
    const { createCatalog } = await import( './index.js' );

    const workflows = [
      {
        name: 'flow1',
        path: '/flows/flow1/workflow.js',
        description: 'desc-flow1',
        aliases: [ 'flow1_old', 'flow1_legacy' ]
      },
      {
        name: 'flow2',
        path: '/flows/flow2/workflow.js',
        description: 'desc-flow2'
      }
    ];

    const catalog = createCatalog( workflows );

    expect( catalog.workflows[0].aliases ).toEqual( [ 'flow1_old', 'flow1_legacy' ] );
    expect( catalog.workflows[1].aliases ).toEqual( [] );
    expect( catalog.workflowNames ).toEqual( {
      flow1: 'flow1',
      flow1_old: 'flow1',
      flow1_legacy: 'flow1',
      flow2: 'flow2'
    } );
  } );

  it( 'sorts workflows by name, whatever order they were loaded in', async () => {
    const { createCatalog } = await import( './index.js' );

    const catalog = createCatalog( [
      { name: 'zendesk_sync', path: '/flows/zendesk_sync/workflow.js' },
      { name: 'blog_writer', path: '/flows/blog_writer/workflow.js' }
    ] );

    expect( catalog.workflows.map( w => w.name ) ).toEqual( [ 'blog_writer', 'zendesk_sync' ] );
    expect( Object.keys( catalog.workflowNames ) ).toEqual( [ 'blog_writer', 'zendesk_sync' ] );
  } );
} );

describe( 'hashCatalog', () => {
  const buildCatalog = async ( { root = '/app', inputSchema = { type: 'object', properties: { company: { type: 'string' } } } } = {} ) => {
    const { Catalog, CatalogWorkflow } = await import( './catalog.js' );
    return new Catalog().addWorkflow( new CatalogWorkflow( {
      name: 'research',
      description: 'Researches a company',
      path: `${root}/workflows/research/workflow.js`,
      inputSchema,
      outputSchema: { type: 'object', properties: { summary: { type: 'string' } } }
    } ) );
  };

  it( 'returns the same sha256 hex digest for the same catalog and version', async () => {
    const { hashCatalog } = await import( './index.js' );

    const hash = hashCatalog( { catalog: await buildCatalog(), version: '1.0.0' } );

    expect( hash ).toMatch( /^[0-9a-f]{64}$/ );
    expect( hashCatalog( { catalog: await buildCatalog(), version: '1.0.0' } ) ).toBe( hash );
  } );

  it( 'changes when a workflow moves, since the catalog publishes its path', async () => {
    const { hashCatalog } = await import( './index.js' );

    expect( hashCatalog( { catalog: await buildCatalog( { root: '/srv/project' } ), version: '1.0.0' } ) )
      .not.toBe( hashCatalog( { catalog: await buildCatalog( { root: '/app' } ), version: '1.0.0' } ) );
  } );

  it( 'changes when a workflow schema changes', async () => {
    const { hashCatalog } = await import( './index.js' );

    expect( hashCatalog( { catalog: await buildCatalog( { inputSchema: { type: 'string' } } ), version: '1.0.0' } ) )
      .not.toBe( hashCatalog( { catalog: await buildCatalog(), version: '1.0.0' } ) );
  } );

  it( 'keeps schema fields named path in the hash', async () => {
    const { hashCatalog } = await import( './index.js' );
    const withPathField = properties => buildCatalog( { inputSchema: { type: 'object', properties } } );

    expect( hashCatalog( { catalog: await withPathField( { path: { type: 'string' } } ), version: '1.0.0' } ) )
      .not.toBe( hashCatalog( { catalog: await withPathField( { path: { type: 'number' } } ), version: '1.0.0' } ) );
  } );

  it( 'changes when the framework version changes', async () => {
    const { hashCatalog } = await import( './index.js' );
    const catalog = await buildCatalog();

    expect( hashCatalog( { catalog, version: '1.1.0' } ) ).not.toBe( hashCatalog( { catalog, version: '1.0.0' } ) );
  } );

  it( 'does not modify the catalog', async () => {
    const { hashCatalog } = await import( './index.js' );
    const catalog = await buildCatalog();
    const snapshot = structuredClone( catalog );

    hashCatalog( { catalog, version: '1.0.0' } );

    expect( catalog ).toEqual( snapshot );
    expect( catalog.workflows[0].path ).toBe( '/app/workflows/research/workflow.js' );
  } );
} );

import { describe, it, expect, vi } from 'vitest';
import { z } from 'zod';

// Provide the same symbol to the module under test and to the test
const METADATA_ACCESS_SYMBOL = Symbol( '__metadata' );
vi.mock( '#consts', () => ( {
  METADATA_ACCESS_SYMBOL
} ) );

describe( 'createCatalog', () => {
  it( 'builds catalog with activities grouped by workflow name and returns Catalog with CatalogWorkflow entries', async () => {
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

    const activity1 = () => {};
    activity1[METADATA_ACCESS_SYMBOL] = {
      name: 'A1',
      path: '/flows/flow1#A1',
      description: 'desc-a1',
      inputSchema: z.object( { in: z.literal( 'a1' ) } ),
      outputSchema: z.object( { out: z.literal( 'a1' ) } )
    };

    const activity2 = () => {};
    activity2[METADATA_ACCESS_SYMBOL] = {
      name: 'A2',
      path: '/flows/flow1#A2',
      description: 'desc-a2',
      inputSchema: z.object( { in: z.literal( 'a2' ) } ),
      outputSchema: z.object( { out: z.literal( 'a2' ) } )
    };

    const activity3 = () => {};
    activity3[METADATA_ACCESS_SYMBOL] = {
      name: 'B1',
      path: '/flows/flow2#B1',
      description: 'desc-b1',
      inputSchema: z.object( { in: z.literal( 'b1' ) } ),
      outputSchema: z.object( { out: z.literal( 'b1' ) } )
    };

    const activity4 = () => {};
    activity4[METADATA_ACCESS_SYMBOL] = {
      name: 'X',
      path: '/other#X',
      description: 'desc-x',
      inputSchema: z.object( { in: z.literal( 'x' ) } ),
      outputSchema: z.object( { out: z.literal( 'x' ) } )
    };

    // Keyed the way the loader keys them: `${workflowName}#${activityName}`
    const activities = {
      'flow1#A1': activity1,
      'flow1#A2': activity2,
      'flow2#B1': activity3,
      '__internal#X': activity4
    };

    const catalog = createCatalog( { workflows, activities } );

    const mapped = catalog.workflows.map( w => ( {
      name: w.name,
      path: w.path,
      description: w.description,
      inputSchema: w.inputSchema,
      outputSchema: w.outputSchema,
      activities: w.activities.map( a => ( {
        name: a.name,
        description: a.description,
        inputSchema: a.inputSchema,
        outputSchema: a.outputSchema
      } ) )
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
        },
        activities: [
          {
            name: 'A1',
            description: 'desc-a1',
            inputSchema: {
              $schema: 'https://json-schema.org/draft/2020-12/schema',
              type: 'object',
              properties: { in: { type: 'string', const: 'a1' } },
              required: [ 'in' ],
              additionalProperties: false
            },
            outputSchema: {
              $schema: 'https://json-schema.org/draft/2020-12/schema',
              type: 'object',
              properties: { out: { type: 'string', const: 'a1' } },
              required: [ 'out' ],
              additionalProperties: false
            }
          },
          {
            name: 'A2',
            description: 'desc-a2',
            inputSchema: {
              $schema: 'https://json-schema.org/draft/2020-12/schema',
              type: 'object',
              properties: { in: { type: 'string', const: 'a2' } },
              required: [ 'in' ],
              additionalProperties: false
            },
            outputSchema: {
              $schema: 'https://json-schema.org/draft/2020-12/schema',
              type: 'object',
              properties: { out: { type: 'string', const: 'a2' } },
              required: [ 'out' ],
              additionalProperties: false
            }
          }
        ]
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
        },
        activities: [
          {
            name: 'B1',
            description: 'desc-b1',
            inputSchema: {
              $schema: 'https://json-schema.org/draft/2020-12/schema',
              type: 'object',
              properties: { in: { type: 'string', const: 'b1' } },
              required: [ 'in' ],
              additionalProperties: false
            },
            outputSchema: {
              $schema: 'https://json-schema.org/draft/2020-12/schema',
              type: 'object',
              properties: { out: { type: 'string', const: 'b1' } },
              required: [ 'out' ],
              additionalProperties: false
            }
          }
        ]
      }
    ] );

    // Original inputs are not mutated
    expect( workflows[0].path ).toBe( '/flows/flow1/workflow.js' );
    expect( workflows[1].path ).toBe( '/flows/flow2/workflow.js' );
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

    const catalog = createCatalog( { workflows, activities: {} } );

    expect( catalog.workflows[0].aliases ).toEqual( [ 'flow1_old', 'flow1_legacy' ] );
    expect( catalog.workflows[1].aliases ).toEqual( [] );
    expect( catalog.workflowNames ).toEqual( {
      flow1: 'flow1',
      flow1_old: 'flow1',
      flow1_legacy: 'flow1',
      flow2: 'flow2'
    } );
  } );

  it( 'sorts workflows and their activities by name, whatever order they were loaded in', async () => {
    const { createCatalog } = await import( './index.js' );
    const createActivity = name => Object.assign( () => {}, { [METADATA_ACCESS_SYMBOL]: { name } } );

    const catalog = createCatalog( {
      workflows: [
        { name: 'zendesk_sync', path: '/flows/zendesk_sync/workflow.js' },
        { name: 'blog_writer', path: '/flows/blog_writer/workflow.js' }
      ],
      activities: {
        'blog_writer#publish': createActivity( 'publish' ),
        'blog_writer#draft': createActivity( 'draft' ),
        'zendesk_sync#fetch': createActivity( 'fetch' )
      }
    } );

    expect( catalog.workflows.map( w => w.name ) ).toEqual( [ 'blog_writer', 'zendesk_sync' ] );
    expect( catalog.workflows[0].activities.map( a => a.name ) ).toEqual( [ 'draft', 'publish' ] );
    expect( Object.keys( catalog.workflowNames ) ).toEqual( [ 'blog_writer', 'zendesk_sync' ] );
  } );
} );

describe( 'hashCatalog', () => {
  const buildCatalog = async ( { root = '/app', stepInputSchema = { type: 'object', properties: { url: { type: 'string' } } } } = {} ) => {
    const { Catalog, CatalogActivity, CatalogWorkflow } = await import( './catalog.js' );
    return new Catalog().addWorkflow( new CatalogWorkflow( {
      name: 'research',
      description: 'Researches a company',
      path: `${root}/workflows/research/workflow.js`,
      inputSchema: { type: 'object', properties: { company: { type: 'string' } } },
      outputSchema: { type: 'object', properties: { summary: { type: 'string' } } },
      activities: [
        new CatalogActivity( {
          name: 'fetchHomepage',
          path: `${root}/workflows/research#fetchHomepage`,
          inputSchema: stepInputSchema,
          outputSchema: { type: 'string' }
        } )
      ]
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

  it( 'changes when a step schema changes', async () => {
    const { hashCatalog } = await import( './index.js' );

    expect( hashCatalog( { catalog: await buildCatalog( { stepInputSchema: { type: 'string' } } ), version: '1.0.0' } ) )
      .not.toBe( hashCatalog( { catalog: await buildCatalog(), version: '1.0.0' } ) );
  } );

  it( 'keeps schema fields named path in the hash', async () => {
    const { hashCatalog } = await import( './index.js' );
    const withPathField = properties => buildCatalog( { stepInputSchema: { type: 'object', properties } } );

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

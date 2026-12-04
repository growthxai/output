import { z } from 'zod';
import { createHash } from 'node:crypto';
import { Catalog, CatalogWorkflow } from './catalog.js';
import { createChildLogger } from '#logger';

const log = createChildLogger( 'Catalog' );

/**
 * Converts a Zod schema to JSON Schema format.
 *
 * @param {any} schema - A zod schema
 * @returns {object|null} JSON Schema object, or null if schema is invalid
 */
const convertToJsonSchema = schema => {
  if ( !schema ) {
    return null;
  }

  try {
    return z.toJSONSchema( schema );
  } catch ( error ) {
    log.warn( 'Invalid schema provided (expected Zod schema)', { error: error.message } );
    return null;
  }
};

const compareByName = ( a, b ) => a.name.localeCompare( b.name, 'en' );

/**
 * Converts the list of workflows into the catalog information, sorted by name.
 *
 * @param {object[]} workflows - The workflows objects, as they are returned from the loader module
 * @returns {Catalog} An catalog instance
 */
export const createCatalog = workflows =>
  workflows.toSorted( compareByName ).reduce( ( catalog, workflow ) =>
    catalog.addWorkflow( new CatalogWorkflow( {
      ...workflow,
      inputSchema: convertToJsonSchema( workflow.inputSchema ),
      outputSchema: convertToJsonSchema( workflow.outputSchema )
    } ) )
  , new Catalog() );

/**
 * Create a hash from the catalog object together with the version of the framework.
 * @param {object} args
 * @param {object} args.catalog
 * @param {string} args.version - Framework version
 * @returns {string} The generated hash
 */
export const hashCatalog = ( { catalog, version } ) => createHash( 'sha256' ).update( JSON.stringify( { catalog, version } ) ).digest( 'hex' );

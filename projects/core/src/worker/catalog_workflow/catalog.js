/**
 * Represents the collection of metadata from the workflows that a worker has.
 */
export class Catalog {
  /**
   * All workflows in the catalog
   * @type {Array<CatalogWorkflow>}
   */
  workflows;

  /**
   * Object, where the key is each workflow name and each workflow alias, the value is the resolved workflow name.
   */
  workflowNames = {};

  constructor() {
    this.workflows = [];
  };

  /**
   * Add a workflow entry to the catalog.
   *
   * @param {CatalogWorkflow} workflow - Workflow to add.
   * @returns {Catalog} This catalog instance (for chaining).
   */
  addWorkflow( workflow ) {
    this.workflows.push( workflow );
    this.workflowNames[workflow.name] = workflow.name;
    for ( const alias of workflow.aliases ) {
      this.workflowNames[alias] = workflow.name;
    }

    return this;
  }
}

/**
 * Base type for catalog entries.
 *
 * Encapsulates common descriptive fields and JSON schemas.
 */
class CatalogEntry {
  /**
   * Name of the entry. Only letters, numbers and _ allowed.
   * @type {string}
   */
  name;
  /**
   * Optional description.
   * @type {string|undefined}
   */
  description;
  /**
   * JSON schema describing the expected input.
   * @type {object}
   */
  inputSchema;
  /**
   * JSON schema describing the produced output.
   * @type {object}
   */
  outputSchema;
  /**
   * Absolute path of the entity in the file system.
   * @type {string}
   */
  path;

  /**
   * @param {Object} params - Entry parameters.
   * @param {string} params.name - Name of the entry.
   * @param {string} [params.description] - Optional description.
   * @param {object} [params.inputSchema] - JSON schema describing the expected input.
   * @param {object} [params.outputSchema] - JSON schema describing the produced output.
   * @param {string} params.path - Absolute path of the entity in the file system.
   */
  constructor( { name, description, inputSchema, outputSchema, path } ) {
    this.name = name;
    this.description = description;
    this.inputSchema = inputSchema;
    this.outputSchema = outputSchema;
    this.path = path;
  };
}

/**
 * @param { CatalogWorkflowOptions}
 */

/**
 * Describes a single workflow within the catalog.
 *
 * @class
 * @extends CatalogEntry
 */
export class CatalogWorkflow extends CatalogEntry {
  /**
   * Alternative names that resolve to this workflow.
   * @type {Array<string>}
   */
  aliases;

  /**
   * @param {Object} params - Entry parameters.
   * @param {string} params.name - Name of the entry.
   * @param {string} [params.description] - Optional description.
   * @param {object} [params.inputSchema] - JSON schema describing the expected input.
   * @param {object} [params.outputSchema] - JSON schema describing the produced output.
   * @param {string} params.path - Absolute path of the entity in the file system.
   * @param {Array<string>} [params.aliases] - Alternative names for this workflow
   */
  constructor( { aliases = [], ...args } ) {
    super( args );
    this.aliases = aliases;
  };
};

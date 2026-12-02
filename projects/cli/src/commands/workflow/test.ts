import { join } from 'node:path';
import { Args, Command, Flags } from '@oclif/core';
import { postWorkflowRun } from '#api/generated/api.js';
import type { WorkflowResultResponse } from '#api/generated/api.js';
import { readAllDatasets, writeDataset } from '#services/datasets.js';
import { fetchWorkflowCatalog } from '#api/workflow_catalog.js';
import { diagnoseMissingEvalWorkflow } from '#utils/eval_diagnostics.js';
import { createErrorFn, handleApiError } from '#utils/error_handler.js';
import { getEvalWorkflowName } from '#utils/eval_naming.js';
import { renderEvalOutput, computeExitCode } from '#utils/eval_render.js';
import { CRITICALITY, EvalOutputSchema } from '@outputai/core/evals';
import type { Dataset, EvalOutput, EvalWorkflowInput } from '@outputai/core/evals';

export default class WorkflowTest extends Command {
  static override description = 'Run evaluations against a workflow using its datasets';

  static override enableJsonFlag = true;

  static override examples = [
    '<%= config.bin %> <%= command.id %> simple',
    '<%= config.bin %> <%= command.id %> simple --cached',
    '<%= config.bin %> <%= command.id %> simple --cached --required-only',
    '<%= config.bin %> <%= command.id %> simple --save',
    '<%= config.bin %> <%= command.id %> simple --dataset basic_input,edge_case',
    '<%= config.bin %> <%= command.id %> simple --json'
  ];

  static override args = {
    workflowName: Args.string( {
      description: 'Name of the workflow to test',
      required: true
    } )
  };

  static override flags = {
    catalog: Flags.string( {
      char: 'c',
      aliases: [ 'task-queue' ],
      charAliases: [ 'q' ],
      deprecateAliases: true,
      description: 'Catalog name for workflow execution (defaults to OUTPUT_CATALOG_ID)',
      env: 'OUTPUT_CATALOG_ID'
    } ),
    cached: Flags.boolean( {
      description: 'Use cached output from dataset files (skip workflow execution)',
      default: false,
      exclusive: [ 'save' ]
    } ),
    save: Flags.boolean( {
      description: 'Run workflow and save output back to dataset files',
      default: false,
      exclusive: [ 'cached' ]
    } ),
    dataset: Flags.string( {
      description: 'Comma-separated list of dataset names to run',
      char: 'd'
    } ),
    evaluator: Flags.string( {
      description: 'Run only this evaluator name. Repeat to select multiple evaluators.',
      multiple: true,
      exclusive: [ 'save' ]
    } ),
    'required-only': Flags.boolean( {
      description: 'Run only required evaluators',
      exclusive: [ 'save' ]
    } )
  };

  async run(): Promise<EvalOutput> {
    const { args, flags } = await this.parse( WorkflowTest );
    const filterNames = flags.dataset?.split( ',' ).map( s => s.trim() );
    const selection = {
      ...( flags.evaluator && { evaluators: flags.evaluator } ),
      ...( flags['required-only'] && { criticality: CRITICALITY.REQUIRED } )
    };

    const evalName = getEvalWorkflowName( args.workflowName );
    await this.ensureEvalWorkflowRegistered( args.workflowName, evalName, selection, flags.catalog );

    const { datasets, dir } = await readAllDatasets( args.workflowName, filterNames );

    if ( datasets.length === 0 ) {
      this.error(
        `No datasets found for workflow "${args.workflowName}".\n` +
        'Generate datasets first: output workflow dataset generate',
        { exit: 1 }
      );
    }

    const preparedDatasets = flags.cached ?
      this.validateDatasets( datasets ) :
      await this.runWorkflowForDatasets( args.workflowName, datasets, flags.save, dir, flags.catalog );

    this.log( `Running eval workflow "${evalName}"...\n` );

    const response = await postWorkflowRun( {
      workflowName: evalName,
      input: { datasets: preparedDatasets, ...selection },
      catalog: flags.catalog
    }, {
      config: { timeout: 600000 }
    } );

    const evalData = response?.data as WorkflowResultResponse | undefined;
    if ( !evalData?.output ) {
      this.error( 'Eval workflow returned no output', { exit: 1 } );
    }

    const evalOutput: EvalOutput = EvalOutputSchema.parse( evalData.output );

    if ( flags.save ) {
      await this.saveEvalResults( evalOutput, preparedDatasets, dir );
    }

    if ( !this.jsonEnabled() ) {
      this.log( renderEvalOutput( evalOutput, evalName ) );
    }

    process.exitCode = computeExitCode( evalOutput );

    return evalOutput;
  }

  private async ensureEvalWorkflowRegistered(
    workflowName: string,
    evalName: string,
    selection: Pick<EvalWorkflowInput, 'evaluators' | 'criticality'>,
    catalog?: string
  ): Promise<void> {
    const workflows = await fetchWorkflowCatalog( catalog ).catch( () => null );
    const evalWorkflow = workflows?.find( w => w.name === evalName );
    if ( workflows && !evalWorkflow ) {
      this.error( await diagnoseMissingEvalWorkflow( workflowName ), { exit: 1 } );
    }

    const inputProperties = evalWorkflow?.inputSchema?.properties;
    if ( ( selection.evaluators && !inputProperties?.evaluators ) || ( selection.criticality && !inputProperties?.criticality ) ) {
      this.error( `The catalog does not advertise evaluator filters for "${evalName}". Start a worker that supports these filters.`, { exit: 1 } );
    }
  }

  private validateDatasets( datasets: Dataset[] ): Dataset[] {
    const missing = datasets.filter( d => d.last_output?.output === undefined );
    if ( missing.length > 0 ) {
      const names = missing.map( d => d.name ).join( ', ' );
      this.error(
        `Datasets missing cached output: ${names}\n` +
        'Run without --cached to execute the workflow, or use --save to cache output.',
        { exit: 1 }
      );
    }
    return datasets;
  }

  private async runWorkflowForDatasets(
    workflowName: string,
    datasets: Dataset[],
    save: boolean,
    dir: string,
    catalog?: string
  ): Promise<Dataset[]> {
    this.log( `Running workflow "${workflowName}" for ${datasets.length} dataset(s)...\n` );

    const results: Dataset[] = [];

    for ( const dataset of datasets ) {
      this.log( `  Running "${dataset.name}"...` );

      const response = await postWorkflowRun( {
        workflowName,
        input: dataset.input,
        catalog
      }, {
        config: { timeout: 600000 }
      } );

      if ( !response?.data ) {
        this.error( `Workflow execution failed for dataset "${dataset.name}"`, { exit: 1 } );
      }

      const updated: Dataset = {
        ...dataset,
        last_output: {
          output: ( response.data as WorkflowResultResponse ).output,
          date: new Date().toISOString()
        }
      };

      if ( save ) {
        const filePath = dataset._source ?? join( dir, `${dataset.name}.yml` );
        await writeDataset( updated, filePath );
        this.log( `    Saved output to ${filePath}` );
      }

      results.push( updated );
    }

    this.log( '' );
    return results;
  }

  private async saveEvalResults(
    evalOutput: EvalOutput,
    datasets: Dataset[],
    dir: string
  ): Promise<void> {
    const now = new Date().toISOString();

    for ( const evalCase of evalOutput.cases ) {
      const dataset = datasets.find( d => d.name === evalCase.datasetName );
      if ( !dataset ) {
        continue;
      }

      const updated: Dataset = {
        ...dataset,
        last_eval: {
          output: evalCase,
          date: now
        }
      };

      const filePath = dataset._source ?? join( dir, `${dataset.name}.yml` );
      await writeDataset( updated, filePath );
      this.log( `  Saved eval result to ${filePath}` );
    }
  }

  async catch( error: Error ): Promise<void> {
    return handleApiError( error, createErrorFn( this ), {
      404: 'Workflow or eval workflow not found. Check the workflow name.',
      500: 'Workflow execution failed.'
    } );
  }
}

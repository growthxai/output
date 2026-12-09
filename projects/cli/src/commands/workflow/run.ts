import { Args, Command, Flags } from '@oclif/core';
import { postWorkflowRun, type WorkflowResultResponse } from '#api/generated/api.js';
import { formatWorkflowResult, isErrorStatus } from '#utils/format_workflow_result.js';
import { createErrorFn, handleCommandError } from '#utils/error_handler.js';
import { resolveInput } from '#utils/resolve_input.js';
import { parseSearchAttributesFlag } from '#utils/search_attributes_flag.js';
import { getRetryDelayFromResponse } from '#utils/header_utils.js';
import { sleep } from '#utils/sleep.js';
import { HttpError } from '#api/http_client.js';

const MAX_RETRIES = 3;

type ExecuteWorkflowParams = {
  body: Parameters<typeof postWorkflowRun>[0];
  options: Parameters<typeof postWorkflowRun>[1];
  log: ( msg: string ) => void;
  attempt?: number;
};

async function executeWorkflow( args: ExecuteWorkflowParams ): Promise<Awaited<ReturnType<typeof postWorkflowRun>>> {
  const { body, options, log, attempt = 0 } = args;
  try {
    return await postWorkflowRun( body, options );
  } catch ( error ) {
    if ( !( error instanceof HttpError ) || attempt >= MAX_RETRIES ) {
      throw error;
    }

    const { response } = error as HttpError;

    const delay = getRetryDelayFromResponse( response );
    if ( delay === null ) {
      throw error;
    }

    log( `Server returned ${response.status} with header "Retry-After". Retrying in ${delay / 1000}s...` );
    await sleep( delay );
    return executeWorkflow( { body, options, log, attempt: attempt + 1 } );
  }
}

export default class WorkflowRun extends Command {
  static override description = 'Execute a workflow synchronously and wait for completion';

  static override enableJsonFlag = true;

  static override examples = [
    '<%= config.bin %> <%= command.id %> simple basic_input',
    '<%= config.bin %> <%= command.id %> simple my_scenario --json',
    '<%= config.bin %> <%= command.id %> simple --input \'{"values":[1,2,3]}\'',
    '<%= config.bin %> <%= command.id %> simple --input input.json',
    '<%= config.bin %> <%= command.id %> simple basic_input --local --json',
    '<%= config.bin %> <%= command.id %> simple --input \'{"key":"value"}\' --catalog my-catalog',
    '<%= config.bin %> <%= command.id %> simple basic_input --search-attributes \'{"ClientId":"acme"}\''
  ];

  static override args = {
    workflowName: Args.string( {
      description: 'Name of the workflow to execute',
      required: true
    } ),
    scenario: Args.string( {
      description: 'Scenario name (resolved from the workflow\'s scenarios/ directory)',
      required: false
    } )
  };

  static override flags = {
    input: Flags.string( {
      char: 'i',
      description: 'Workflow input as JSON string or file path (overrides scenario)',
      required: false
    } ),
    local: Flags.boolean( {
      description: 'Build and execute once with an isolated, headless Temporal dev server',
      exclusive: [ 'search-attributes' ]
    } ),
    catalog: Flags.string( {
      char: 'c',
      aliases: [ 'task-queue' ],
      charAliases: [ 'q' ],
      deprecateAliases: true,
      description: 'Catalog name for workflow execution (defaults to OUTPUT_CATALOG_ID)',
      env: 'OUTPUT_CATALOG_ID'
    } ),
    'search-attributes': Flags.string( {
      char: 'a',
      description: 'Temporal search attributes as a JSON object or file path, e.g. {"ClientId":"acme"}. ' +
        'Each attribute must be registered on the namespace',
      required: false
    } )
  };

  async run(): Promise<WorkflowResultResponse> {
    const { args, flags } = await this.parse( WorkflowRun );

    const inputOptions = {
      workflowName: args.workflowName,
      scenario: args.scenario,
      inputFlag: flags.input,
      commandName: 'run',
      catalog: flags.catalog,
      json: this.jsonEnabled()
    };

    if ( flags.local ) {
      const { runLocalWorkflow } = await import( '#services/local_workflow_run.js' );
      const result = await runLocalWorkflow( inputOptions );
      this.log( `Local run logs: ${result.logDirectory}` );
      return this.showResult( result );
    }

    const searchAttributes = parseSearchAttributesFlag( flags['search-attributes'] );
    const input = await resolveInput( inputOptions );

    this.log( `Executing workflow: ${args.workflowName}...` );

    const response = await executeWorkflow( {
      body: {
        workflowName: args.workflowName,
        input,
        catalog: flags.catalog,
        searchAttributes
      },
      options: { config: { timeout: 600000 } as const },
      log: msg => this.log( msg )
    } );

    if ( !response || !response.data ) {
      this.error( 'API returned invalid response', { exit: 1 } );
    }

    return this.showResult( response.data as WorkflowResultResponse );
  }

  private showResult( data: WorkflowResultResponse ): WorkflowResultResponse {
    this.log( `\n${formatWorkflowResult( data )}` );

    if ( isErrorStatus( data.status ) ) {
      process.exitCode = 1;
    }

    return data;
  }

  async catch( error: Error ): Promise<void> {
    return handleCommandError( error, createErrorFn( this ), {
      404: 'Workflow not found. Check the workflow name.',
      500: 'Workflow execution failed.',
      503: 'Workflow service temporarily unavailable.'
    } );
  }
}

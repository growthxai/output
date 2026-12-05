/* eslint-disable @typescript-eslint/no-explicit-any */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { HttpError } from '#api/http_client.js';

vi.mock( '#api/generated/api.js', () => ( {
  postWorkflowRun: vi.fn()
} ) );

vi.mock( '#utils/resolve_input.js', () => ( {
  resolveInput: vi.fn()
} ) );

vi.mock( '#utils/sleep.js', () => ( {
  sleep: vi.fn().mockResolvedValue( undefined )
} ) );

vi.mock( '#services/local_workflow_run.js', () => ( {
  runLocalWorkflow: vi.fn()
} ) );

describe( 'workflow run command', () => {
  beforeEach( async () => {
    vi.clearAllMocks();
    delete process.env.OUTPUT_CATALOG_ID;
    const { resolveInput } = await import( '#utils/resolve_input.js' );
    const { sleep } = await import( '#utils/sleep.js' );
    vi.mocked( resolveInput ).mockResolvedValue( {} );
    vi.mocked( sleep ).mockResolvedValue( undefined );
  } );

  describe( 'command definition', () => {
    it( 'should export a valid OCLIF command', async () => {
      const WorkflowRun = ( await import( './run.js' ) ).default;
      expect( WorkflowRun ).toBeDefined();
      expect( WorkflowRun.description ).toContain( 'Execute a workflow' );
      expect( WorkflowRun.args ).toHaveProperty( 'workflowName' );
      expect( WorkflowRun.flags ).toHaveProperty( 'input' );
      expect( WorkflowRun.flags ).toHaveProperty( 'catalog' );
    } );

    it( 'should have correct flag configuration', async () => {
      const WorkflowRun = ( await import( './run.js' ) ).default;
      expect( WorkflowRun.enableJsonFlag ).toBe( true );
      expect( WorkflowRun.flags.input.required ).toBe( false );
    } );

    it( 'should have optional scenario argument', async () => {
      const WorkflowRun = ( await import( './run.js' ) ).default;
      expect( WorkflowRun.args ).toHaveProperty( 'scenario' );
      expect( WorkflowRun.args.scenario.required ).toBe( false );
    } );
  } );

  describe( 'run()', () => {
    const createCommand = async () => {
      const WorkflowRun = ( await import( './run.js' ) ).default;
      const { postWorkflowRun } = await import( '#api/generated/api.js' );
      const { resolveInput } = await import( '#utils/resolve_input.js' );

      const cmd = new WorkflowRun( [ 'my_workflow' ], {} as any );
      cmd.log = vi.fn();
      cmd.error = vi.fn( () => {
        throw new Error( 'error called' );
      } ) as any;
      ( cmd as any ).parse = vi.fn().mockResolvedValue( {
        args: { workflowName: 'my_workflow', scenario: undefined },
        flags: { input: undefined, catalog: undefined, format: 'text' }
      } );

      return { cmd, postWorkflowRun: vi.mocked( postWorkflowRun ), resolveInput: vi.mocked( resolveInput ) };
    };

    it( 'calls postWorkflowRun and logs output on success', async () => {
      const { cmd, postWorkflowRun, resolveInput } = await createCommand();
      resolveInput.mockResolvedValue( { key: 'value' } );
      postWorkflowRun.mockResolvedValue( {
        data: {
          v: '2',
          workflowId: 'wf-1',
          runId: 'run-1',
          status: 'completed',
          input: { key: 'value' },
          output: 'ok',
          trace: null,
          error: null
        },
        status: 200,
        headers: new Headers()
      } as any );

      await cmd.run();

      expect( resolveInput ).toHaveBeenCalledWith( expect.objectContaining( {
        workflowName: 'my_workflow',
        commandName: 'run',
        catalog: undefined,
        json: false
      } ) );
      expect( postWorkflowRun ).toHaveBeenCalledTimes( 1 );
      expect( postWorkflowRun ).toHaveBeenCalledWith(
        { workflowName: 'my_workflow', input: { key: 'value' }, catalog: undefined },
        expect.objectContaining( { config: { timeout: 600000 } } )
      );
      expect( cmd.log ).toHaveBeenCalledWith( 'Executing workflow: my_workflow...' );
      expect( cmd.log ).toHaveBeenCalledWith( expect.stringMatching( /\n/ ) );
    } );

    it( 'routes a local run through the isolated runner and retains diagnostics in the JSON result', async () => {
      const { cmd, postWorkflowRun, resolveInput } = await createCommand();
      const { runLocalWorkflow } = await import( '#services/local_workflow_run.js' );
      ( cmd as any ).parse.mockResolvedValue( {
        args: { workflowName: 'my_workflow', scenario: 'smoke' },
        flags: { catalog: 'probe', local: true }
      } );
      const result = {
        v: '2', workflowId: 'wf-1', runId: 'run-1', status: 'completed', input: {}, output: 'ok',
        trace: null, error: null, logDirectory: '/tmp/output-local'
      } as const;
      vi.mocked( runLocalWorkflow ).mockResolvedValue( result );

      expect( await cmd.run() ).toEqual( result );
      expect( runLocalWorkflow ).toHaveBeenCalledWith( expect.objectContaining( {
        workflowName: 'my_workflow', scenario: 'smoke', catalog: 'probe'
      } ) );
      expect( cmd.log ).toHaveBeenCalledWith( 'Local run logs: /tmp/output-local' );
      expect( postWorkflowRun ).not.toHaveBeenCalled();
      expect( resolveInput ).not.toHaveBeenCalled();
    } );

    it( 'threads the resolved catalog to resolveInput and postWorkflowRun', async () => {
      const { cmd, postWorkflowRun, resolveInput } = await createCommand();
      ( cmd as any ).parse = vi.fn().mockResolvedValue( {
        args: { workflowName: 'my_workflow', scenario: 'basic' },
        flags: { input: undefined, catalog: 'my-catalog', format: 'text' }
      } );
      resolveInput.mockResolvedValue( { key: 'value' } );
      postWorkflowRun.mockResolvedValue( {
        data: {
          v: '2',
          workflowId: 'wf-1',
          runId: 'run-1',
          status: 'completed',
          input: { key: 'value' },
          output: {},
          trace: null,
          error: null
        },
        status: 200,
        headers: new Headers()
      } as any );

      await cmd.run();

      expect( resolveInput ).toHaveBeenCalledWith( expect.objectContaining( {
        workflowName: 'my_workflow',
        scenario: 'basic',
        commandName: 'run',
        catalog: 'my-catalog'
      } ) );
      expect( postWorkflowRun ).toHaveBeenCalledWith(
        expect.objectContaining( { catalog: 'my-catalog' } ),
        expect.anything()
      );
    } );

    it( 'passes --search-attributes to postWorkflowRun', async () => {
      const { cmd, postWorkflowRun } = await createCommand();
      ( cmd as any ).parse = vi.fn().mockResolvedValue( {
        args: { workflowName: 'my_workflow', scenario: 'basic' },
        flags: { input: undefined, catalog: undefined, 'search-attributes': '{"ClientId":"acme"}', format: 'text' }
      } );
      postWorkflowRun.mockResolvedValue( {
        data: { v: '2', workflowId: 'wf-1', runId: 'run-1', status: 'completed', input: {}, output: {}, trace: null, error: null },
        status: 200,
        headers: new Headers()
      } as any );

      await cmd.run();

      expect( postWorkflowRun ).toHaveBeenCalledWith(
        expect.objectContaining( { searchAttributes: { ClientId: 'acme' } } ),
        expect.anything()
      );
    } );

    it( 'rejects invalid --search-attributes before calling the API', async () => {
      const { cmd, postWorkflowRun } = await createCommand();
      ( cmd as any ).parse = vi.fn().mockResolvedValue( {
        args: { workflowName: 'my_workflow', scenario: 'basic' },
        flags: { input: undefined, catalog: undefined, 'search-attributes': '["acme"]', format: 'text' }
      } );

      await expect( cmd.run() ).rejects.toThrow( '--search-attributes must be a JSON object' );
      expect( postWorkflowRun ).not.toHaveBeenCalled();
    } );

    it( 'retries when response has Retry-After and succeeds on second attempt', async () => {
      const { cmd, postWorkflowRun, resolveInput } = await createCommand();
      resolveInput.mockResolvedValue( {} );
      const headers = new Headers( { 'Retry-After': '1' } );
      postWorkflowRun
        .mockRejectedValueOnce( new HttpError( 'Unavailable', { status: 503, headers } ) )
        .mockResolvedValueOnce( {
          data: {
            v: '2',
            workflowId: 'wf-1',
            runId: 'run-1',
            status: 'completed',
            input: {},
            output: {},
            trace: null,
            error: null
          },
          status: 200,
          headers: new Headers()
        } as any );

      await cmd.run();

      expect( postWorkflowRun ).toHaveBeenCalledTimes( 2 );
      expect( cmd.log ).toHaveBeenCalledWith( expect.stringMatching( /Retry-After.*Retrying in/ ) );
    } );

    it( 'does not retry when response has no Retry-After and throws', async () => {
      const { cmd, postWorkflowRun, resolveInput } = await createCommand();
      resolveInput.mockResolvedValue( {} );
      postWorkflowRun.mockRejectedValue(
        new HttpError( 'Unavailable', { status: 503, headers: new Headers() } )
      );

      await expect( cmd.run() ).rejects.toThrow( HttpError );

      expect( postWorkflowRun ).toHaveBeenCalledTimes( 1 );
    } );

    it( 'does not retry on non-503 error and throws', async () => {
      const { cmd, postWorkflowRun, resolveInput } = await createCommand();
      resolveInput.mockResolvedValue( {} );
      postWorkflowRun.mockRejectedValue( new HttpError( 'Not found', { status: 404 } ) );

      await expect( cmd.run() ).rejects.toThrow( HttpError );

      expect( postWorkflowRun ).toHaveBeenCalledTimes( 1 );
    } );

    it( 'calls error when API returns no data', async () => {
      const { cmd, postWorkflowRun, resolveInput } = await createCommand();
      resolveInput.mockResolvedValue( {} );
      postWorkflowRun.mockResolvedValue( { data: undefined, status: 200, headers: new Headers() } as any );

      await expect( cmd.run() ).rejects.toThrow( 'error called' );

      expect( cmd.error ).toHaveBeenCalledWith( 'API returned invalid response', { exit: 1 } );
    } );
  } );
} );

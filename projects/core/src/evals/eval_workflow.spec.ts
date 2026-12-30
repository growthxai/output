import { describe, it, expect, vi, beforeEach } from 'vitest';
import { CancelledFailure } from '@temporalio/workflow';
import { INVOKE_ACTIVITY_SYMBOL, METADATA_ACCESS_SYMBOL } from '#consts';
import { evalWorkflow } from './eval_workflow.js';
import { EvalOutputSchema } from './schemas.js';
import type { EvalOutput } from './schemas.js';

type EvalWorkflowRunner = {
  ( input: { datasets: Array<Record<string, unknown>> } ): Promise<EvalOutput>
};

const workflowMock = vi.hoisted( () => vi.fn( ( { fn }: { fn: unknown } ) => fn ) );

vi.mock( '#interface/workflow', () => ( { workflow: workflowMock } ) );

const createEvaluator = ( metadata?: { name?: string } ) =>
  Object.assign( async () => ( { value: true, confidence: 1 } ), metadata ? { [METADATA_ACCESS_SYMBOL]: metadata } : {} );

describe( 'evalWorkflow', () => {
  beforeEach( () => {
    vi.clearAllMocks();
    delete ( globalThis as Record<symbol, unknown> )[INVOKE_ACTIVITY_SYMBOL];
  } );

  it( 'resolves evaluator names from the component metadata', async () => {
    const evaluator = createEvaluator( { name: 'quality_eval' } );
    const workflowFn = evalWorkflow( {
      name: 'quality',
      evals: [ {
        evaluator,
        interpret: { type: 'boolean' }
      } ]
    } ) as EvalWorkflowRunner;
    const invokeActivity = vi.fn().mockResolvedValue( { value: true, confidence: 1, feedback: [], dimensions: [] } );
    ( globalThis as Record<symbol, unknown> )[INVOKE_ACTIVITY_SYMBOL] = invokeActivity;

    const output = await workflowFn( {
      datasets: [ {
        name: 'case_1',
        input: { prompt: 'hello' },
        last_output: { output: { answer: 'hello' } },
        ground_truth: {
          shared: 'value',
          evals: {
            quality_eval: { expected: 'hello' }
          }
        }
      } ]
    } );

    expect( invokeActivity ).toHaveBeenCalledWith( 'quality_eval', {
      input: { prompt: 'hello' },
      output: { answer: 'hello' },
      ground_truth: { shared: 'value', expected: 'hello' }
    } );
    expect( output.cases[0].evaluators[0] ).toMatchObject( {
      name: 'quality_eval',
      verdict: 'pass',
      criticality: 'required'
    } );
  } );

  it( 'uses evaluator names replaced by the workflow rewriter', async () => {
    const workflowFn = evalWorkflow( {
      name: 'quality',
      evals: [ {
        evaluator: 'bundled_eval' as unknown as Function,
        interpret: { type: 'boolean' }
      } ]
    } ) as EvalWorkflowRunner;
    const invokeActivity = vi.fn().mockResolvedValue( { value: true, confidence: 1, feedback: [], dimensions: [] } );
    ( globalThis as Record<symbol, unknown> )[INVOKE_ACTIVITY_SYMBOL] = invokeActivity;

    const output = await workflowFn( { datasets: [ { name: 'case_1', input: {}, last_output: { output: {} } } ] } );

    expect( invokeActivity ).toHaveBeenCalledWith( 'bundled_eval', expect.any( Object ) );
    expect( output.cases[0].evaluators[0] ).toMatchObject( { name: 'bundled_eval', verdict: 'pass' } );
  } );

  it( 'starts evaluators concurrently up to the per-case limit and returns them in definition order', async () => {
    const names = [ 'first', 'second', 'third' ];
    const workflowFn = evalWorkflow( {
      name: 'quality',
      evals: names.map( name => ( { evaluator: createEvaluator( { name } ), interpret: { type: 'boolean' } } ) ),
      config: { evaluatorConcurrency: 2 }
    } ) as EvalWorkflowRunner;
    const result = { value: true, confidence: 1 };
    const first = Promise.withResolvers<typeof result>();
    const second = Promise.withResolvers<typeof result>();
    const invokeActivity = vi.fn().mockReturnValueOnce( first.promise ).mockReturnValueOnce( second.promise ).mockResolvedValue( result );
    ( globalThis as Record<symbol, unknown> )[INVOKE_ACTIVITY_SYMBOL] = invokeActivity;

    const execution = workflowFn( { datasets: [ { name: 'case_1', input: {} } ] } );
    expect( invokeActivity.mock.calls.map( ( [ name ] ) => name ) ).toEqual( [ 'first', 'second' ] );

    second.resolve( result );
    await vi.waitFor( () => expect( invokeActivity ).toHaveBeenCalledTimes( 3 ) );
    first.resolve( result );

    const output = await execution;
    expect( output.cases[0].evaluators.map( evaluator => evaluator.name ) ).toEqual( names );
  } );

  it.each( [
    { criticality: 'informational', expectedVerdict: 'pass' },
    { criticality: 'required', expectedVerdict: 'fail' }
  ] as const )( 'keeps sibling verdicts when a $criticality evaluator throws', async ( { criticality, expectedVerdict } ) => {
    const workflowFn = evalWorkflow( {
      name: 'quality',
      evals: [
        { evaluator: createEvaluator( { name: 'before' } ), interpret: { type: 'boolean' } },
        { evaluator: createEvaluator( { name: 'broken' } ), criticality, interpret: { type: 'boolean' } },
        { evaluator: createEvaluator( { name: 'after' } ), interpret: { type: 'boolean' } }
      ],
      config: { evaluatorConcurrency: 1 }
    } ) as EvalWorkflowRunner;
    const invokeActivity = vi.fn().mockResolvedValue( { value: true, confidence: 1 } )
      .mockResolvedValueOnce( { value: true, confidence: 1 } ).mockRejectedValueOnce( new Error( 'evaluator unavailable' ) );
    ( globalThis as Record<symbol, unknown> )[INVOKE_ACTIVITY_SYMBOL] = invokeActivity;

    const output = EvalOutputSchema.parse( await workflowFn( { datasets: [ { name: 'case_1', input: {} } ] } ) );

    expect( output.cases[0] ).toMatchObject( {
      verdict: expectedVerdict,
      evaluators: [
        { name: 'before', verdict: 'pass' },
        { name: 'broken', verdict: 'fail', criticality, error: 'evaluator unavailable' },
        { name: 'after', verdict: 'pass' }
      ]
    } );
  } );

  it( 'propagates Temporal cancellation', async () => {
    const workflowFn = evalWorkflow( {
      name: 'quality',
      evals: [ { evaluator: createEvaluator( { name: 'cancelled' } ), interpret: { type: 'boolean' } } ]
    } ) as EvalWorkflowRunner;
    const cancellation = new CancelledFailure( 'cancelled' );
    ( globalThis as Record<symbol, unknown> )[INVOKE_ACTIVITY_SYMBOL] = vi.fn().mockRejectedValue( cancellation );

    await expect( workflowFn( { datasets: [ { name: 'case_1', input: {} } ] } ) ).rejects.toBe( cancellation );
  } );

  it( 'rejects non-component evaluators', () => {
    const evaluator = createEvaluator();

    expect( () => evalWorkflow( {
      name: 'quality',
      evals: [ {
        evaluator,
        interpret: { type: 'boolean' }
      } ]
    } ) ).toThrow( 'Evaluator passed to evalWorkflow was not created with evaluator().' );
  } );

  it( 'rejects component evaluators without a component name', () => {
    const evaluator = createEvaluator( {} );

    expect( () => evalWorkflow( {
      name: 'quality',
      evals: [ {
        evaluator,
        interpret: { type: 'boolean' }
      } ]
    } ) ).toThrow( 'Evaluator component doesn\'t have a name.' );
  } );
} );

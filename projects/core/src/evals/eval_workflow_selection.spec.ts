import { afterEach, describe, expect, it, vi } from 'vitest';
import { INVOKE_ACTIVITY_SYMBOL } from '#consts';
import { evalWorkflow } from './eval_workflow.js';
import { verify } from './verify.js';
import { Verdict } from './verdict.js';
import type { EvalOutput } from './schemas.js';

const registered = {
  first: verify( { name: 'first' }, () => Verdict.isTrue( true ) ),
  optional: verify( { name: 'optional' }, () => Verdict.isTrue( true ) ),
  last: verify( { name: 'last' }, () => Verdict.isTrue( true ) )
};
const input = { datasets: [ { name: 'case_1', input: {} } ] };

const buildWorkflow = () => evalWorkflow( {
  name: 'quality_eval',
  evals: [
    { evaluator: registered.first, interpret: { type: 'boolean' } },
    { evaluator: registered.optional, criticality: 'informational', interpret: { type: 'boolean' } },
    { evaluator: registered.last, interpret: { type: 'boolean' } }
  ]
} ) as ( input: unknown ) => Promise<EvalOutput>;

describe( 'evalWorkflow evaluator selection', () => {
  afterEach( () => {
    delete ( globalThis as Record<symbol, unknown> )[INVOKE_ACTIVITY_SYMBOL];
  } );

  it.each( [
    { filters: {}, expected: [ 'first', 'optional', 'last' ] },
    { filters: { evaluators: [ 'last', 'first', 'last' ] }, expected: [ 'first', 'last' ] },
    { filters: { criticality: 'required' }, expected: [ 'first', 'last' ] },
    { filters: { evaluators: [ 'optional', 'last' ], criticality: 'required' }, expected: [ 'last' ] }
  ] )( 'runs only the selected evaluators for $filters', async ( { filters, expected } ) => {
    const invoke = vi.fn().mockResolvedValue( { value: true, confidence: 1 } );
    ( globalThis as Record<symbol, unknown> )[INVOKE_ACTIVITY_SYMBOL] = invoke;
    const workflow = buildWorkflow();

    const output = await workflow( { ...input, ...filters } );

    expect( invoke.mock.calls.map( ( [ name ] ) => name ) ).toEqual( expected );
    expect( output.cases[0].evaluators.map( evaluator => evaluator.name ) ).toEqual( expected );
  } );

  it.each( [ [ [] ], [ [ 'missing' ] ] ] )( 'rejects invalid evaluator names %j', async evaluators => {
    const workflow = buildWorkflow();
    await expect( workflow( { ...input, evaluators } ) ).rejects.toThrow( /input validation failed/ );
  } );

  it( 'rejects a filter combination that selects no evaluator', async () => {
    const workflow = buildWorkflow();
    await expect( workflow( { ...input, evaluators: [ 'optional' ], criticality: 'required' } ) )
      .rejects.toThrow( 'Evaluator filters did not match any configured evaluators.' );
  } );
} );

import { z } from 'zod';
import { ActivityFailure, inWorkflowContext, isCancellation, patched } from '@temporalio/workflow';
import { workflow } from '#interface/workflow';
import { executeInParallel } from '#interface/workflow_utils';
import type { EvaluationResult } from '#interface/evaluation_result';
import { INVOKE_ACTIVITY_SYMBOL, METADATA_ACCESS_SYMBOL } from '#consts';
import { VERDICT, CRITICALITY, DatasetSchema, EvalOutputSchema } from './schemas.js';
import { interpretResult } from './interpret.js';
import { aggregateCaseVerdict } from './aggregate.js';
import type { InterpretConfig, EvalOutput, Dataset, Criticality, EvaluatorResult } from './schemas.js';

export interface EvalDefinition {
  evaluator: Function;
  criticality?: Criticality;
  interpret: InterpretConfig;
}

export interface EvalWorkflowConfig {
  /** Maximum number of dataset cases in flight. Defaults to 10. */
  concurrency?: number;
  /** Maximum number of evaluators in flight per case. Defaults to 4. */
  evaluatorConcurrency?: number;
}

export type EvalWorkflowInput = { datasets: Dataset[] };

export type EvalWorkflowFn = (
  input: EvalWorkflowInput,
  context: unknown
) => Promise<EvalOutput>;

export interface EvalWorkflowOptions {
  name: string;
  evals: EvalDefinition[];
  fn?: EvalWorkflowFn;
  config?: EvalWorkflowConfig;
}

interface ResolvedEvalDef {
  name: string;
  criticality: Criticality;
  interpret: InterpretConfig;
}

const createEvaluatorInput = ( dataset: Dataset, name: string ) => {
  const { evals: perEvalTruth, ...globalTruth } = dataset.ground_truth ?? {};
  return {
    input: dataset.input,
    output: dataset.last_output?.output,
    ground_truth: { ...globalTruth, ...perEvalTruth?.[name] }
  };
};

const createEvaluatorResult = ( evalDef: ResolvedEvalDef, result: EvaluationResult ): EvaluatorResult => ( {
  name: evalDef.name,
  verdict: interpretResult( result, evalDef.interpret ),
  criticality: evalDef.criticality,
  confidence: result.confidence,
  reasoning: result.reasoning,
  feedback: result.feedback?.length ? result.feedback : undefined
} );

const errorMessage = ( error: unknown ): string => error instanceof Error ? error.message : String( error );

// Inside the workflow bundle, the rewriter replaces evaluator imports with their activity names.
const resolveEvaluatorName = ( evaluator: Function | string ): string => {
  if ( typeof evaluator === 'string' ) {
    return evaluator;
  }
  const metadata = ( evaluator as Function & { [METADATA_ACCESS_SYMBOL]?: { name?: string } } )[METADATA_ACCESS_SYMBOL];
  if ( !metadata ) {
    throw new Error( 'Evaluator passed to evalWorkflow was not created with evaluator().' );
  }
  if ( !metadata.name ) {
    throw new Error( 'Evaluator component doesn\'t have a name.' );
  }
  return metadata.name;
};

export function evalWorkflow( { name, evals, fn, config = {} }: EvalWorkflowOptions ): unknown {
  const concurrency = config.concurrency ?? 10;
  const evaluatorConcurrency = z.number().int().positive().parse( config.evaluatorConcurrency ?? 4 );

  const evalDefs: ResolvedEvalDef[] = evals.map( def => ( {
    name: resolveEvaluatorName( def.evaluator ),
    criticality: def.criticality ?? CRITICALITY.REQUIRED,
    interpret: def.interpret
  } ) );

  const defaultFn = async function ( this: unknown, input: EvalWorkflowInput ) {
    const invoke = ( globalThis as unknown as Record<symbol, ( name: string, input: unknown ) => Promise<unknown>> )[
      INVOKE_ACTIVITY_SYMBOL
    ];
    // Both concurrent scheduling and continuing past a failed evaluator change recorded activity commands.
    const parallelEvaluators = !inWorkflowContext() || patched( 'outputai-eval-parallel-evaluators-v1' );

    const jobs = input.datasets.map( ( dataset: Dataset ) => async () => {
      const evaluatorResults: EvaluatorResult[] = [];

      if ( parallelEvaluators ) {
        const evaluatorJobs = evalDefs.map( evalDef => async () => {
          const result = await invoke( evalDef.name, createEvaluatorInput( dataset, evalDef.name ) ) as EvaluationResult;
          return createEvaluatorResult( evalDef, result );
        } );
        const outcomes = await executeInParallel( { jobs: evaluatorJobs, concurrency: evaluatorConcurrency } );
        for ( const [ i, outcome ] of outcomes.entries() ) {
          if ( outcome.ok ) {
            evaluatorResults.push( outcome.result );
            continue;
          }
          if ( isCancellation( outcome.error ) ) {
            throw outcome.error;
          }
          const { name, criticality } = evalDefs[i];
          const cause = outcome.error instanceof ActivityFailure ? outcome.error.cause ?? outcome.error : outcome.error;
          evaluatorResults.push( { name, criticality, verdict: VERDICT.FAIL, error: errorMessage( cause ) } );
        }
      } else {
        for ( const evalDef of evalDefs ) {
          const result = await invoke( evalDef.name, createEvaluatorInput( dataset, evalDef.name ) ) as EvaluationResult;
          evaluatorResults.push( createEvaluatorResult( evalDef, result ) );
        }
      }

      const caseVerdict = aggregateCaseVerdict( evaluatorResults );

      return {
        datasetName: dataset.name,
        verdict: caseVerdict,
        evaluators: evaluatorResults
      };
    } );

    const results = await executeInParallel( { jobs, concurrency } );
    const cases = results.map( ( r, i ) => {
      if ( r.ok ) {
        return r.result;
      }
      if ( parallelEvaluators && isCancellation( r.error ) ) {
        throw r.error;
      }
      const datasetName = input.datasets[i]?.name ?? `dataset_${i}`;
      return {
        datasetName,
        verdict: VERDICT.FAIL,
        evaluators: [ {
          name: '_error',
          verdict: VERDICT.FAIL,
          criticality: CRITICALITY.REQUIRED,
          reasoning: errorMessage( r.error )
        } ]
      };
    } );

    const passed = cases.filter( c => c.verdict === VERDICT.PASS ).length;
    const partial = cases.filter( c => c.verdict === VERDICT.PARTIAL ).length;
    const failed = cases.filter( c => c.verdict === VERDICT.FAIL ).length;
    const total = cases.length;

    return {
      cases,
      summary: {
        total,
        passed,
        partial,
        failed,
        acceptableRate: total > 0 ? ( passed + partial ) / total : 0
      }
    };
  };

  return workflow( {
    name,
    description: `Eval workflow for ${name}`,
    inputSchema: z.object( { datasets: z.array( DatasetSchema ) } ),
    outputSchema: EvalOutputSchema,
    fn: fn ?? defaultFn
  } );
}

import { z } from 'zod';
import { workflow } from '#interface/workflow';
import { executeInParallel } from '#interface/workflow_utils';
import type { EvaluationResult } from '#interface/evaluation_result';
import { INVOKE_ACTIVITY_SYMBOL, METADATA_ACCESS_SYMBOL } from '#consts';
import { ValidationError } from '#errors';
import { VERDICT, CRITICALITY, DatasetSchema, EvalOutputSchema, CriticalitySchema } from './schemas.js';
import { interpretResult } from './interpret.js';
import { aggregateCaseVerdict } from './aggregate.js';
import type { InterpretConfig, EvalOutput, Dataset, Criticality } from './schemas.js';

export interface EvalDefinition {
  evaluator: Function;
  criticality?: Criticality;
  interpret: InterpretConfig;
}

export interface EvalWorkflowConfig {
  concurrency?: number;
}

export type EvalWorkflowInput = {
  datasets: Dataset[];
  /** Run only these registered evaluator names. */
  evaluators?: string[];
  /** Run only evaluators with this criticality. */
  criticality?: Criticality;
};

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

  const registeredEvalDefs: ResolvedEvalDef[] = evals.map( def => ( {
    name: resolveEvaluatorName( def.evaluator ),
    criticality: def.criticality ?? CRITICALITY.REQUIRED,
    interpret: def.interpret
  } ) );
  const evaluatorNames = [ ...new Set( registeredEvalDefs.map( def => def.name ) ) ];
  const evaluatorNameSchema = evaluatorNames.length > 0 ? z.enum( evaluatorNames ) : z.never();

  const defaultFn = async function ( this: unknown, input: EvalWorkflowInput ) {
    const names = input.evaluators && new Set( input.evaluators );
    const hasFilters = names !== undefined || input.criticality !== undefined;
    const evalDefs = hasFilters ? registeredEvalDefs.filter( def =>
      ( !names || names.has( def.name ) ) && ( !input.criticality || def.criticality === input.criticality )
    ) : registeredEvalDefs;
    if ( hasFilters && evalDefs.length === 0 ) {
      throw new ValidationError( 'Evaluator filters did not match any configured evaluators.' );
    }

    const invoke = ( globalThis as unknown as Record<symbol, ( name: string, input: unknown ) => Promise<unknown>> )[
      INVOKE_ACTIVITY_SYMBOL
    ];

    const jobs = input.datasets.map( ( dataset: Dataset ) => async () => {
      const evaluatorResults = [];

      for ( const evalDef of evalDefs ) {
        const { evals: perEvalTruth, ...globalTruth } = dataset.ground_truth ?? {};
        const evalTruth = perEvalTruth?.[evalDef.name] ?? {};
        const mergedTruth = { ...globalTruth, ...evalTruth };

        const result = await invoke( evalDef.name, {
          input: dataset.input,
          output: dataset.last_output?.output,
          ground_truth: mergedTruth
        } ) as EvaluationResult;

        const verdict = interpretResult( result, evalDef.interpret );

        evaluatorResults.push( {
          name: evalDef.name,
          verdict,
          criticality: evalDef.criticality,
          confidence: result.confidence,
          reasoning: result.reasoning,
          feedback: result.feedback?.length ? result.feedback : undefined
        } );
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
      const datasetName = input.datasets[i]?.name ?? `dataset_${i}`;
      return {
        datasetName,
        verdict: VERDICT.FAIL,
        evaluators: [ {
          name: '_error',
          verdict: VERDICT.FAIL,
          criticality: CRITICALITY.REQUIRED,
          reasoning: r.error instanceof Error ? r.error.message : String( r.error )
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

  const datasetInputSchema = z.object( { datasets: z.array( DatasetSchema ) } );
  return workflow( {
    name,
    description: `Eval workflow for ${name}`,
    inputSchema: fn ? datasetInputSchema : datasetInputSchema.extend( {
      evaluators: z.array( evaluatorNameSchema ).min( 1 ).optional(),
      criticality: CriticalitySchema.optional()
    } ),
    outputSchema: EvalOutputSchema,
    fn: fn ?? defaultFn
  } );
}

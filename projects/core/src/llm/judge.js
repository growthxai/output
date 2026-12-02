import { Output } from 'ai';
import { z } from 'zod';
import { EvaluationBooleanResult, EvaluationNumberResult, EvaluationStringResult, EvaluationVerdictResult } from '#interface/evaluation_result';
import { generateText } from './generate.js';

const CONFIDENCE = 0.9;

const verdictSchema = z.object( { verdict: z.enum( [ 'pass', 'partial', 'fail' ] ), reasoning: z.string() } );
const scoreSchema = z.object( { score: z.number(), reasoning: z.string() } );
const booleanSchema = z.object( { result: z.boolean(), reasoning: z.string() } );
const labelSchema = z.object( { label: z.string(), reasoning: z.string() } );

const judge = async ( { prompt, variables, schema }, defaultSchema, toResult ) => {
  const outputSchema = schema === undefined ? defaultSchema : schema;
  const { output } = await generateText( { prompt, variables, output: Output.object( { schema: outputSchema } ) } );
  const result = toResult( output );
  return schema === undefined ? result : Object.assign( result, { data: output } );
};

/**
 * Ask an LLM judge for a pass, partial, or fail verdict.
 */
export const judgeVerdict = args => judge( args, verdictSchema, ( { verdict, reasoning } ) =>
  new EvaluationVerdictResult( { value: verdict, confidence: CONFIDENCE, reasoning } ) );

/**
 * Ask an LLM judge for a numeric score.
 */
export const judgeScore = args => judge( args, scoreSchema, ( { score, reasoning } ) =>
  new EvaluationNumberResult( { value: score, confidence: CONFIDENCE, reasoning } ) );

/**
 * Ask an LLM judge for a true or false answer.
 */
export const judgeBoolean = args => judge( args, booleanSchema, ( { result, reasoning } ) =>
  new EvaluationBooleanResult( { value: result, confidence: CONFIDENCE, reasoning } ) );

/**
 * Ask an LLM judge for a label.
 */
export const judgeLabel = args => judge( args, labelSchema, ( { label, reasoning } ) =>
  new EvaluationStringResult( { value: label, confidence: CONFIDENCE, reasoning } ) );

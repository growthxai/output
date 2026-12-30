import { readFile } from 'node:fs/promises';
import { FatalError } from '@outputai/core';
import { verify, Verdict } from '@outputai/core/evals';

export const first = verify( { name: 'read_fixture' }, async () => {
  const contents = await readFile( new URL( './evaluators.js', import.meta.url ), 'utf8' );
  return Verdict.isTrue( contents.length > 0 );
} );

export const second = verify( { name: 'optional_check' }, ( { context } ) => {
  if ( context.ground_truth.throw ) {
    throw new FatalError( 'probe evaluator failed' );
  }
  return Verdict.isTrue( true );
} );

export const third = verify( { name: 'last_check' }, () => Verdict.isTrue( true ) );

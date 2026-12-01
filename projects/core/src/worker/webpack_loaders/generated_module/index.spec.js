import { describe, it, expect } from 'vitest';
import loadGeneratedModule from './index.mjs';

describe( 'generated_module loader', () => {
  it( 'returns the content from its options instead of the source on disk', () => {
    const context = { getOptions: () => ( { content: 'export const a = 1;' } ) };

    expect( loadGeneratedModule.call( context, 'export {};' ) ).toBe( 'export const a = 1;' );
  } );
} );

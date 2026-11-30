import { describe, expect, it } from 'vitest';
import { parseInvocationArgs } from './parse_invocation_args.js';

describe( 'worker/parse_invocation_args', () => {
  it( 'reads the caller dir from the first argument after the script', () => {
    expect( parseInvocationArgs( [ 'node', 'index.js', '/caller/dir' ] ) ).toEqual( { callerDir: '/caller/dir', buildOnly: false } );
  } );

  it( 'enables build only when --check is passed', () => {
    expect( parseInvocationArgs( [ 'node', 'index.js', '/caller/dir', '--check' ] ) ).toEqual( { callerDir: '/caller/dir', buildOnly: true } );
  } );

  it( 'finds --check among other flags', () => {
    expect( parseInvocationArgs( [ 'node', 'index.js', '/caller/dir', '--verbose', '--check' ] ).buildOnly ).toBe( true );
  } );

  it( 'does not treat a caller dir named --check as the flag', () => {
    expect( parseInvocationArgs( [ 'node', 'index.js', '--check' ] ) ).toEqual( { callerDir: '--check', buildOnly: false } );
  } );

  it( 'defaults to process.argv', () => {
    const originalArgv = process.argv;
    process.argv = [ 'node', 'index.js', '/process/dir', '--check' ];

    try {
      expect( parseInvocationArgs() ).toEqual( { callerDir: '/process/dir', buildOnly: true } );
    } finally {
      process.argv = originalArgv;
    }
  } );
} );

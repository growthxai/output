import { describe, expect, it } from 'vitest';
import { isTerminalRunStatus } from './use_run_detail.js';

describe( 'isTerminalRunStatus', () => {
  it( 'returns true for completed states', () => {
    expect( isTerminalRunStatus( 'completed' ) ).toBe( true );
    expect( isTerminalRunStatus( 'failed' ) ).toBe( true );
    expect( isTerminalRunStatus( 'cancelled' ) ).toBe( true );
    expect( isTerminalRunStatus( 'terminated' ) ).toBe( true );
    expect( isTerminalRunStatus( 'timed_out' ) ).toBe( true );
  } );

  it( 'returns false for in-progress states', () => {
    expect( isTerminalRunStatus( 'running' ) ).toBe( false );
    expect( isTerminalRunStatus( 'continued_as_new' ) ).toBe( false );
  } );

  it( 'returns false for nullish input', () => {
    expect( isTerminalRunStatus( null ) ).toBe( false );
    expect( isTerminalRunStatus( undefined ) ).toBe( false );
    expect( isTerminalRunStatus( '' ) ).toBe( false );
  } );
} );

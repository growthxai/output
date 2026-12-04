import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { fetchChangedFiles, fetchPrConversation } from './pr_review_github.js';
import { findSummaryComment, formatPrHistory, parseReviewMarker } from './pr_review_history.js';

vi.mock( './pr_review_github.js', () => ( {
  fetchChangedFiles: vi.fn(),
  fetchPrConversation: vi.fn()
} ) );

vi.mock( './pr_review_history.js', () => ( {
  findSummaryComment: vi.fn(),
  formatPrHistory: vi.fn( () => 'history' ),
  parseReviewMarker: vi.fn()
} ) );

const threads = [ { path: 'a.js', comments: [] } ];
const summary = { body: '## PR review' };
const comments = [ summary ];

const runScript = async ( { argv = [ '483' ], env = { GITHUB_REPOSITORY: 'growthxai/output', HEAD_SHA: 'head' } } = {} ) => {
  process.argv = [ 'node', 'collect_pr_history.mjs', ...argv ];
  Object.assign( process.env, env );
  vi.resetModules();
  await import( './collect_pr_history.mjs' );
};

describe( 'collect_pr_history.mjs', () => {
  const originalArgv = process.argv;
  const originalEnv = { ...process.env };

  beforeEach( () => {
    vi.mocked( fetchPrConversation ).mockReset().mockReturnValue( { threads, comments } );
    vi.mocked( fetchChangedFiles ).mockReset();
    vi.mocked( findSummaryComment ).mockReset().mockReturnValue( summary );
    vi.mocked( parseReviewMarker ).mockReset().mockReturnValue( [] );
    vi.mocked( formatPrHistory ).mockClear();
    vi.spyOn( process.stdout, 'write' ).mockImplementation( () => true );
    vi.spyOn( process, 'exit' ).mockImplementation( code => {
      throw new Error( `exit ${code}` );
    } );
    vi.spyOn( console, 'error' ).mockImplementation( () => {} );
    delete process.env.GITHUB_REPOSITORY;
    delete process.env.HEAD_SHA;
  } );

  afterEach( () => {
    process.argv = originalArgv;
    process.env = { ...originalEnv };
    vi.restoreAllMocks();
  } );

  it( 'prints the history with the changes since the last stored run', async () => {
    const files = [ { filename: 'a.js', status: 'modified' } ];
    vi.mocked( parseReviewMarker ).mockReturnValue( [ { sha: 'old' }, { sha: 'last' } ] );
    vi.mocked( fetchChangedFiles ).mockReturnValue( files );

    await runScript();

    expect( fetchPrConversation ).toHaveBeenCalledWith( 'growthxai/output', '483' );
    expect( findSummaryComment ).toHaveBeenCalledWith( comments );
    expect( parseReviewMarker ).toHaveBeenCalledWith( '## PR review' );
    expect( fetchChangedFiles ).toHaveBeenCalledWith( 'growthxai/output', 'last', 'head' );
    expect( formatPrHistory ).toHaveBeenCalledWith( {
      runs: [ { sha: 'old' }, { sha: 'last' } ],
      legacySummary: undefined,
      changes: { baseSha: 'last', files },
      threads,
      comments
    } );
    expect( process.stdout.write ).toHaveBeenCalledWith( 'history' );
  } );

  it( 'reports unknown changes when the last run cannot be compared', async () => {
    vi.mocked( parseReviewMarker ).mockReturnValue( [ { sha: 'gone' } ] );
    vi.mocked( fetchChangedFiles ).mockImplementation( () => {
      throw new Error( 'Not Found' );
    } );

    await runScript();

    expect( formatPrHistory ).toHaveBeenCalledWith( expect.objectContaining( { changes: { baseSha: 'gone' } } ) );
  } );

  it( 'passes a summary without stored runs as the legacy summary', async () => {
    await runScript();

    expect( fetchChangedFiles ).not.toHaveBeenCalled();
    expect( formatPrHistory ).toHaveBeenCalledWith( expect.objectContaining( { runs: [], legacySummary: '## PR review', changes: null } ) );
  } );

  it( 'starts empty on the first review', async () => {
    vi.mocked( findSummaryComment ).mockReturnValue( undefined );

    await runScript();

    expect( parseReviewMarker ).not.toHaveBeenCalled();
    expect( formatPrHistory ).toHaveBeenCalledWith( { runs: [], legacySummary: undefined, changes: null, threads, comments } );
  } );

  it( 'exits with usage when an input is missing', async () => {
    await expect( runScript( { env: { GITHUB_REPOSITORY: 'growthxai/output' } } ) ).rejects.toThrow( 'exit 1' );

    expect( console.error ).toHaveBeenCalledWith( expect.stringContaining( 'Usage:' ) );
    expect( fetchPrConversation ).not.toHaveBeenCalled();
  } );
} );

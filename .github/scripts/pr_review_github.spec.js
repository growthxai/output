import { describe, it, expect, vi, beforeEach } from 'vitest';
import { execFileSync } from 'node:child_process';
import { fetchChangedFiles, fetchPrConversation, runGh } from './pr_review_github.js';

vi.mock( 'node:child_process', () => ( { execFileSync: vi.fn() } ) );

const findArg = ( args, prefix ) => args.find( arg => arg.startsWith( prefix ) );

describe( 'runGh()', () => {
  beforeEach( () => {
    vi.mocked( execFileSync ).mockReset();
  } );

  it( 'runs gh with the arguments and returns its stdout', () => {
    vi.mocked( execFileSync ).mockReturnValue( 'out' );

    expect( runGh( [ 'api', 'x' ] ) ).toBe( 'out' );
    expect( execFileSync ).toHaveBeenCalledWith( 'gh', [ 'api', 'x' ], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 } );
  } );
} );

describe( 'fetchPrConversation()', () => {
  beforeEach( () => {
    vi.mocked( execFileSync ).mockReset();
  } );

  it( 'queries the PR and flattens thread comments', () => {
    const threadComment = { author: { login: 'claude' }, authorAssociation: 'NONE', body: 'finding', createdAt: 't' };
    const issueComment = { databaseId: 7, author: { login: 'github-actions' }, authorAssociation: 'NONE', body: '## PR review', createdAt: 't' };
    const thread = { isResolved: true, isOutdated: false, path: 'a.js', line: 1, originalLine: 1 };
    vi.mocked( execFileSync ).mockReturnValue( JSON.stringify( {
      data: {
        repository: {
          pullRequest: {
            reviewThreads: { nodes: [ { ...thread, comments: { nodes: [ threadComment ] } } ] },
            comments: { nodes: [ issueComment ] }
          }
        }
      }
    } ) );

    expect( fetchPrConversation( 'growthxai/output', '483' ) ).toEqual( {
      threads: [ { ...thread, comments: [ threadComment ] } ],
      comments: [ issueComment ]
    } );

    const [ , args ] = vi.mocked( execFileSync ).mock.calls[0];
    expect( args.slice( 0, 2 ) ).toEqual( [ 'api', 'graphql' ] );
    expect( args ).toEqual( expect.arrayContaining( [ 'owner=growthxai', 'name=output', 'number=483' ] ) );
    expect( args[args.indexOf( 'number=483' ) - 1] ).toBe( '-F' );
  } );

  it( 'asks for the newest threads and comments, with the fields the history and sticky comment use', () => {
    vi.mocked( execFileSync ).mockReturnValue( JSON.stringify( {
      data: { repository: { pullRequest: { reviewThreads: { nodes: [] }, comments: { nodes: [] } } } }
    } ) );

    fetchPrConversation( 'growthxai/output', '1' );

    const query = findArg( vi.mocked( execFileSync ).mock.calls[0][1], 'query=' );
    expect( query ).toContain( 'reviewThreads( last: 100 )' );
    expect( query ).toContain( 'comments( last: 100 )' );
    [ 'isResolved', 'isOutdated', 'path', 'originalLine', 'databaseId', 'authorAssociation', 'createdAt', 'author { login }' ]
      .forEach( field => expect( query ).toContain( field ) );
  } );
} );

describe( 'fetchChangedFiles()', () => {
  beforeEach( () => {
    vi.mocked( execFileSync ).mockReset();
  } );

  it( 'compares the two commits and returns the files', () => {
    const files = [ { filename: 'a.js', status: 'modified', patch: '+x' } ];
    vi.mocked( execFileSync ).mockReturnValue( JSON.stringify( files ) );

    expect( fetchChangedFiles( 'growthxai/output', 'base', 'head' ) ).toEqual( files );
    expect( execFileSync ).toHaveBeenCalledWith(
      'gh',
      [ 'api', 'repos/growthxai/output/compare/base...head', '--jq', '[ .files[] | { filename, status, patch } ]' ],
      expect.any( Object )
    );
  } );

  it( 'throws when gh fails', () => {
    vi.mocked( execFileSync ).mockImplementation( () => {
      throw new Error( 'Not Found' );
    } );

    expect( () => fetchChangedFiles( 'growthxai/output', 'gone', 'head' ) ).toThrow( 'Not Found' );
  } );
} );

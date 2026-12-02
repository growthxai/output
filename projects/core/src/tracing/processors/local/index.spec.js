import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// In-memory fs mock store
const store = { files: new Map(), entries: [] };
const mkdirSyncMock = vi.fn();
const writeFileSyncMock = vi.fn();
const appendFileSyncMock = vi.fn( ( path, data ) => {
  const prev = store.files.get( path ) ?? '';
  store.files.set( path, prev + data );
} );
const readFileSyncMock = vi.fn( path => store.files.get( path ) ?? '' );
const opendirMock = vi.fn();
const lstatSyncMock = vi.fn();
const rmSyncMock = vi.fn();
const createWriteStreamMock = vi.fn( path => ( { path } ) );
const logWarnMock = vi.fn();

vi.mock( 'node:fs', () => ( {
  mkdirSync: mkdirSyncMock,
  writeFileSync: writeFileSyncMock,
  appendFileSync: appendFileSyncMock,
  readFileSync: readFileSyncMock,
  lstatSync: lstatSyncMock,
  rmSync: rmSyncMock,
  createWriteStream: createWriteStreamMock
} ) );
vi.mock( 'node:fs/promises', () => ( { opendir: opendirMock } ) );
vi.mock( '#logger', () => ( { createChildLogger: () => ( { warn: logWarnMock } ) } ) );

const pipelineMock = vi.fn( async ( source, destination ) => {
  const chunks = [];
  for await ( const chunk of source ) {
    chunks.push( Buffer.isBuffer( chunk ) ? chunk : Buffer.from( chunk ) );
  }
  store.files.set( destination.path, Buffer.concat( chunks ).toString( 'utf8' ) );
} );
vi.mock( 'node:stream/promises', () => ( { pipeline: pipelineMock } ) );

vi.mock( 'json-stream-stringify', async () => {
  const { Readable } = await import( 'node:stream' );
  return {
    JsonStreamStringify: class extends Readable {
      constructor( body ) {
        super();
        this.body = body;
      }

      _read() {
        this.push( JSON.stringify( this.body ) );
        this.push( null );
      }
    }
  };
} );

const buildTraceTreeMock = vi.fn( entries => ( { count: entries.length } ) );
vi.mock( '../../tools/build_trace_tree.js', () => ( { default: buildTraceTreeMock } ) );

/** Flush happens when the root id matches runId and action is not 'start', or when action is 'error'. */
const rootStart = ( runId, ts ) => ( { id: runId, action: 'start', timestamp: ts } );
const rootEnd = ( runId, ts ) => ( { id: runId, action: 'end', timestamp: ts } );
const childTick = ( id, ts ) => ( { id, action: 'tick', timestamp: ts } );
const dirEntry = ( name, isFile = true ) => ( { name, isFile: () => isFile } );
const hourMs = 60 * 60 * 1000;

describe( 'tracing/processors/local', () => {
  const startTime = Date.parse( '2020-01-02T03:04:05.678Z' );
  const traceInfo = {
    workflowId: 'id1',
    runId: 'run-1',
    workflowType: 'WF',
    startTime
  };

  beforeEach( () => {
    vi.clearAllMocks();
    vi.resetModules();
    vi.useFakeTimers( { toFake: [ 'setTimeout', 'Date' ] } );
    store.files.clear();
    store.entries = [];
    lstatSyncMock.mockReset();
    opendirMock.mockReset().mockImplementation( async () => ( {
      async *[Symbol.asyncIterator]() {
        yield* store.entries;
      }
    } ) );
    process.argv[2] = '/tmp/project';
    delete process.env.OUTPUT_TRACE_HOST_PATH;
  } );

  afterEach( () => {
    vi.useRealTimers();
  } );

  it( 'init(): expires inactive journals and keeps recently updated ones', async () => {
    const { init } = await import( './index.js' );

    const now = Date.now();
    const old = now - ( 8 * 24 * hourMs );
    store.entries = [
      dirEntry( `${old}_inactive.trace` ),
      dirEntry( `${old}_active.trace` ),
      dirEntry( `${old}_gone.trace` ),
      dirEntry( `${old}_directory.trace`, false ),
      dirEntry( `${old}_finished.json` )
    ];
    lstatSyncMock
      .mockReturnValueOnce( { isFile: () => true, mtimeMs: old } )
      .mockReturnValueOnce( { isFile: () => true, mtimeMs: now } )
      .mockReturnValueOnce( undefined );

    await init();

    expect( mkdirSyncMock ).toHaveBeenCalledWith( expect.stringMatching( /temp\/traces$/ ), { recursive: true } );
    expect( lstatSyncMock ).toHaveBeenCalledTimes( 3 );
    expect( rmSyncMock ).toHaveBeenCalledTimes( 1 );
    expect( rmSyncMock ).toHaveBeenCalledWith( expect.stringContaining( `${old}_inactive.trace` ), { force: true } );
  } );

  it( 'sweeps journals after they expire while the worker is idle', async () => {
    const { init } = await import( './index.js' );
    const mtimeMs = Date.now() - ( 7 * 24 * hourMs ) + ( hourMs / 2 );
    store.entries = [ dirEntry( `${mtimeMs}_idle.trace` ) ];
    lstatSyncMock.mockReturnValue( { isFile: () => true, mtimeMs } );

    await Promise.all( [ init(), init() ] );
    expect( rmSyncMock ).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync( hourMs );
    expect( rmSyncMock ).toHaveBeenCalledTimes( 1 );
    expect( opendirMock ).toHaveBeenCalledTimes( 2 );
  } );

  it( 'retries the sweep after a filesystem error', async () => {
    const { init } = await import( './index.js' );
    opendirMock.mockRejectedValueOnce( new Error( 'directory unavailable' ) );

    await init();
    expect( logWarnMock ).toHaveBeenCalledWith( 'Failed to clean up expired local trace journals', {
      error: 'directory unavailable'
    } );
    await vi.advanceTimersByTimeAsync( hourMs );
    expect( opendirMock ).toHaveBeenCalledTimes( 2 );
  } );

  it( 'keeps recent root events available when a late child error rewrites the trace', async () => {
    const { exec, init } = await import( './index.js' );
    await init();
    await exec( { traceInfo, entry: rootStart( traceInfo.runId, startTime ) } );
    await exec( { traceInfo, entry: rootEnd( traceInfo.runId, startTime + 1 ) } );

    store.entries = [ dirEntry( `${startTime}_${traceInfo.runId}.trace` ) ];
    lstatSyncMock.mockReturnValue( { isFile: () => true, mtimeMs: Date.now() } );
    await vi.advanceTimersByTimeAsync( hourMs );
    expect( rmSyncMock ).not.toHaveBeenCalled();

    const lateError = { id: 'step-1', action: 'error', timestamp: startTime + 2 };
    await exec( { traceInfo, entry: lateError } );
    expect( buildTraceTreeMock ).toHaveBeenLastCalledWith( [
      rootStart( traceInfo.runId, startTime ), rootEnd( traceInfo.runId, startTime + 1 ), lateError
    ] );
  } );

  it( 'exec(): appends each entry and writes aggregated tree once on root workflow end', async () => {
    const { exec, init } = await import( './index.js' );
    await init();

    await exec( { traceInfo, entry: rootStart( traceInfo.runId, startTime ) } );
    await exec( { traceInfo, entry: childTick( 'child-1', startTime + 1 ) } );
    await exec( { traceInfo, entry: rootEnd( traceInfo.runId, startTime + 2 ) } );

    expect( buildTraceTreeMock ).toHaveBeenCalledTimes( 1 );
    expect( buildTraceTreeMock.mock.calls[0][0] ).toHaveLength( 3 );

    expect( createWriteStreamMock ).toHaveBeenCalledTimes( 1 );
    expect( pipelineMock ).toHaveBeenCalledTimes( 1 );
    const [ writtenPath ] = createWriteStreamMock.mock.calls[0];
    expect( writtenPath ).toMatch( /\/tmp\/project\/logs\/runs\/WF\// );
    expect( JSON.parse( store.files.get( writtenPath ) ).count ).toBe( 3 );
  } );

  it( 'exec(): does not build or write on non-flush entries', async () => {
    const { exec, init } = await import( './index.js' );
    await init();

    await exec( { traceInfo, entry: rootStart( traceInfo.runId, startTime ) } );
    await exec( { traceInfo, entry: childTick( 'child-1', startTime + 1 ) } );

    expect( buildTraceTreeMock ).not.toHaveBeenCalled();
    expect( writeFileSyncMock ).not.toHaveBeenCalled();
    expect( createWriteStreamMock ).not.toHaveBeenCalled();
    expect( pipelineMock ).not.toHaveBeenCalled();
  } );

  it( 'exec(): flushes on error action before root end', async () => {
    const { exec, init } = await import( './index.js' );
    await init();

    await exec( { traceInfo, entry: rootStart( traceInfo.runId, startTime ) } );
    await exec( { traceInfo, entry: { id: 'step-1', action: 'error', timestamp: startTime + 1 } } );

    expect( buildTraceTreeMock ).toHaveBeenCalledTimes( 1 );
    expect( buildTraceTreeMock.mock.calls[0][0] ).toHaveLength( 2 );
    expect( createWriteStreamMock ).toHaveBeenCalledTimes( 1 );
    expect( pipelineMock ).toHaveBeenCalledTimes( 1 );
  } );

  it( 'getDestination(): returns absolute path under callerDir logs', async () => {
    const { getDestination } = await import( './index.js' );

    const destination = getDestination( {
      ...traceInfo,
      workflowId: 'workflow-id-123',
      workflowType: 'test-workflow'
    } );

    expect( destination ).toMatch( /^\/|^[A-Z]:\\/i );
    expect( destination ).toBe(
      '/tmp/project/logs/runs/test-workflow/2020-01-02-03-04-05-678Z_workflow-id-123.json'
    );
  } );

  it( 'exec(): writes under process.argv[2] logs even when OUTPUT_TRACE_HOST_PATH is set', async () => {
    const { exec, init } = await import( './index.js' );

    process.env.OUTPUT_TRACE_HOST_PATH = '/host/path/logs';

    await init();

    await exec( { traceInfo, entry: rootStart( traceInfo.runId, startTime ) } );
    await exec( { traceInfo, entry: rootEnd( traceInfo.runId, startTime + 1 ) } );

    expect( createWriteStreamMock ).toHaveBeenCalledTimes( 1 );
    const [ writtenPath ] = createWriteStreamMock.mock.calls[0];

    expect( writtenPath ).not.toContain( '/host/path/logs' );
    expect( writtenPath ).toMatch( /\/tmp\/project\/logs\/runs\/WF\// );
  } );

  it( 'getDestination(): returns OUTPUT_TRACE_HOST_PATH when set', async () => {
    const { getDestination } = await import( './index.js' );

    process.env.OUTPUT_TRACE_HOST_PATH = '/host/path/logs';

    const destination = getDestination( {
      ...traceInfo,
      workflowId: 'workflow-id-123',
      workflowType: 'test-workflow'
    } );

    expect( destination ).toBe( '/host/path/logs/runs/test-workflow/2020-01-02-03-04-05-678Z_workflow-id-123.json' );
  } );

  it( 'separation of write and report paths works correctly', async () => {
    const { exec, getDestination, init } = await import( './index.js' );

    process.env.OUTPUT_TRACE_HOST_PATH = '/Users/ben/project/logs';

    await init();

    const testTraceInfo = {
      ...traceInfo,
      workflowId: 'workflow-id-123',
      runId: 'run-123',
      workflowType: 'test-workflow'
    };

    await exec( { traceInfo: testTraceInfo, entry: rootStart( testTraceInfo.runId, startTime ) } );
    await exec( { traceInfo: testTraceInfo, entry: rootEnd( testTraceInfo.runId, startTime + 1 ) } );

    const destination = getDestination( testTraceInfo );

    const [ writtenPath ] = createWriteStreamMock.mock.calls[0];
    expect( writtenPath ).not.toContain( '/Users/ben/project' );
    expect( writtenPath ).toMatch( /\/tmp\/project\/logs\/runs\/test-workflow\// );
    expect( JSON.parse( store.files.get( writtenPath ) ).count ).toBe( 2 );

    expect( destination ).toBe( '/Users/ben/project/logs/runs/test-workflow/2020-01-02-03-04-05-678Z_workflow-id-123.json' );
  } );
} );

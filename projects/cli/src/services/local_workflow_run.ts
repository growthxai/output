import { spawn, type ChildProcess } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { closeSync, existsSync, openSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, realpath, rmdir } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { parseEnv } from 'node:util';
import { Client, Connection, WorkflowFailedError, WorkflowNotFoundError } from '@temporalio/client';
import { CLIError } from '@oclif/core/errors';
import type { TraceInfoV2, WorkflowResultV2Response } from '#api/generated/api.js';
import { isTerminalStatus } from '#utils/format_workflow_result.js';
import { getWorkflowsBasePath } from '#utils/paths.js';
import { resolveInput, type ResolveInputOptions } from '#utils/resolve_input.js';

const HOST = '127.0.0.1';
const STARTUP_TIMEOUT_MS = 30_000;
const WORKFLOW_TIMEOUT_MS = 600_000;
const SHUTDOWN_TIMEOUT_MS = 5_000;

type LocalResult = WorkflowResultV2Response & { logDirectory: string };
type ProcessResult = { error?: Error; code?: number | null; signal?: NodeJS.Signals | null };
type LoggedProcess = { child: ChildProcess; result: Promise<ProcessResult> };
type Catalog = { workflows: Array<{ name: string; aliases?: string[]; path: string }> };

function startProcess( command: string, args: string[], cwd: string, env: NodeJS.ProcessEnv, logFile: string ): LoggedProcess {
  const fd = openSync( logFile, 'w', 0o600 );
  try {
    // The build script may launch its own children. A separate process group gives
    // this invocation a way to interrupt the whole build without touching the parent terminal.
    const child = spawn( command, args, { cwd, env, detached: true, stdio: [ 'ignore', fd, fd ] } );
    const result = new Promise<ProcessResult>( resolve => {
      child.once( 'error', error => resolve( { error } ) );
      child.once( 'exit', ( code, signal ) => resolve( { code, signal } ) );
    } );
    return { child, result };
  } finally {
    closeSync( fd );
  }
}

function signalProcessGroup( pid: number, signal: NodeJS.Signals ): void {
  try {
    process.kill( -pid, signal );
  } catch ( error ) {
    if ( ( error as NodeJS.ErrnoException ).code !== 'ESRCH' ) {
      throw error;
    }
  }
}

async function stopProcess( { child, result }: LoggedProcess ): Promise<void> {
  if ( !child.pid || child.exitCode !== null || child.signalCode !== null ) {
    return;
  }
  signalProcessGroup( child.pid, 'SIGTERM' );
  const stopped = await Promise.race( [ result, delay( SHUTDOWN_TIMEOUT_MS, undefined, { ref: false } ) ] );
  if ( !stopped ) {
    signalProcessGroup( child.pid, 'SIGKILL' );
    await result;
  }
}

const describeExit = ( { error, code, signal }: ProcessResult ) => error?.message ?? ( signal ? `signal ${signal}` : `exit code ${code}` );

async function choosePort(): Promise<number> {
  const server = createServer().listen( 0, HOST );
  await once( server, 'listening' );
  const address = server.address();
  await new Promise<void>( ( resolve, reject ) => server.close( error => error ? reject( error ) : resolve() ) );
  if ( !address || typeof address === 'string' ) {
    throw new Error( 'Could not allocate a loopback port for Temporal.' );
  }
  return address.port;
}

async function waitFor<T>( signal: AbortSignal, test: () => Promise<T | undefined>, label: string ): Promise<T> {
  const deadline = Date.now() + STARTUP_TIMEOUT_MS;
  while ( Date.now() < deadline ) {
    signal.throwIfAborted();
    const value = await test();
    if ( value !== undefined ) {
      return value;
    }
    await delay( 150, undefined, { signal } );
  }
  throw new Error( `Timed out waiting for ${label}.` );
}

async function projectEnv( directory: string ): Promise<NodeJS.ProcessEnv> {
  const contents = await readFile( join( directory, '.env' ), 'utf8' ).catch( ( error: NodeJS.ErrnoException ) => {
    if ( error.code === 'ENOENT' ) {
      return '';
    }
    throw error;
  } );
  return { ...parseEnv( contents ), ...process.env };
}

async function lockProject( directory: string ): Promise<string> {
  // Generated builds replace dist in place. Serialize local runs within the
  // checkout so a second build cannot remove files from a live worker.
  const key = createHash( 'sha256' ).update( await realpath( directory ) ).digest( 'hex' );
  const lock = join( tmpdir(), `output-local-${key}.lock` );
  await mkdir( lock, { mode: 0o700 } ).catch( ( error: NodeJS.ErrnoException ) => {
    if ( error.code === 'EEXIST' ) {
      throw new Error( `A local run already holds the project build lock at ${lock}.`, { cause: error } );
    }
    throw error;
  } );
  return lock;
}

async function waitForTemporal( connection: Connection, namespace: string, signal: AbortSignal ): Promise<void> {
  // The random namespace also verifies that the listener on our chosen port
  // belongs to this run if another process won the race to bind it.
  await waitFor( signal, () =>
    connection.withDeadline( Date.now() + 750, async () => {
      await connection.workflowService.describeNamespace( { namespace } );
      return true;
    } ).catch( () => undefined ), 'local Temporal' );
}

async function readCatalog( client: Client, catalogId: string, signal: AbortSignal ): Promise<Catalog> {
  const catalog = client.workflow.getHandle( catalogId );
  // First wait for the worker to create the catalog. A query then waits for a
  // poller to process it, so no user workflow is submitted to an unready worker.
  await waitFor( signal, () => catalog.describe().catch( error => {
    if ( error instanceof WorkflowNotFoundError ) {
      return undefined;
    }
    throw error;
  } ), 'the local worker catalog' );
  return client.connection.withDeadline( Date.now() + STARTUP_TIMEOUT_MS, () => catalog.query<Catalog>( 'get' ) );
}

function workflowError( failure: WorkflowFailedError ): NonNullable<LocalResult['error']> {
  const chain: Error[] = [ failure ];
  while ( chain.length < 10 && chain.at( -1 )?.cause instanceof Error ) {
    chain.push( chain.at( -1 )!.cause as Error );
  }
  const root = chain.at( -1 )! as Error & { type?: string };
  const activity = chain.find( ( error ): error is Error & { activityType: string } =>
    'activityType' in error && typeof error.activityType === 'string'
  );
  return { name: root.type ?? root.name, message: root.message, activityType: activity?.activityType };
}

async function executeWorkflow(
  client: Client, taskQueue: string, workflowName: string, input: unknown, logDirectory: string
): Promise<LocalResult> {
  const handle = await client.workflow.start( workflowName, {
    workflowId: `local-${randomUUID()}`,
    taskQueue,
    args: [ input ],
    workflowExecutionTimeout: WORKFLOW_TIMEOUT_MS
  } );
  const outcome = await handle.result().then( ( output: unknown ) => ( { output, error: null } ), error => {
    if ( error instanceof WorkflowFailedError ) {
      return { output: null, error: workflowError( error ) };
    }
    throw error;
  } );
  const description = await handle.describe();
  const status = isTerminalStatus( description.status.name.toLowerCase() );
  if ( !status ) {
    throw new Error( `Workflow "${handle.workflowId}" returned without a terminal execution status.` );
  }
  const legacy = description.memo?.payloadVersion !== '2' ?
    outcome.output as { output?: unknown; trace?: TraceInfoV2 } | null : null;
  return {
    v: '2', workflowId: handle.workflowId, runId: description.runId, status, input: input ?? null,
    output: ( legacy ? legacy.output : outcome.output ) ?? null,
    trace: ( description.memo?.trace as TraceInfoV2 | undefined ) ?? legacy?.trace ?? null,
    error: outcome.error, logDirectory
  };
}

export async function runLocalWorkflow( options: ResolveInputOptions ): Promise<LocalResult> {
  // Inline and file input errors should fail before allocating any processes.
  const hasScenario = !!options.scenario && !options.inputFlag;
  const input = hasScenario ? undefined : await resolveInput( options );
  if ( process.platform === 'win32' ) {
    throw new Error( 'Local workflow runs need the Unix Output worker launcher. Use Linux, macOS, or WSL.' );
  }
  const directory = getWorkflowsBasePath();
  const workerBin = join( directory, 'node_modules', '.bin', 'output-worker' );
  if ( !existsSync( workerBin ) ) {
    throw new Error( 'The project has no installed output-worker. Install the project dependencies before running locally.' );
  }
  const catalogId = options.catalog ?? 'output-local';
  if ( !/^[a-z0-9_.@-]+$/i.test( catalogId ) ) {
    throw new Error( 'The local catalog name may only contain letters, numbers, underscores, dots, @ and hyphens.' );
  }

  const logDirectory = await mkdtemp( join( tmpdir(), 'output-local-' ) );
  const namespace = `output-local-${randomUUID()}`;
  const controller = new AbortController();
  const { signal } = controller;
  const processes: LoggedProcess[] = [];
  const state = { stopping: false, connection: undefined as Connection | undefined, lock: undefined as string | undefined };
  const interrupt = ( received: NodeJS.Signals ) =>
    controller.abort( new CLIError( `Local run interrupted by ${received}. Logs: ${logDirectory}`, { exit: received === 'SIGINT' ? 130 : 143 } ) );
  const deadline = setTimeout( () => controller.abort( new Error( 'Local run exceeded the ten-minute limit.' ) ), WORKFLOW_TIMEOUT_MS );
  deadline.unref();
  const ownProcess = ( entry: LoggedProcess, label: string ) => {
    processes.push( entry );
    void entry.result.then( result => {
      if ( !state.stopping ) {
        controller.abort( new Error( `${label} stopped before the local run completed (${describeExit( result )}).` ) );
      }
    } );
  };

  process.on( 'SIGINT', interrupt );
  process.on( 'SIGTERM', interrupt );
  try {
    state.lock = await lockProject( directory );
    const env = await projectEnv( directory );
    signal.throwIfAborted();
    const build = startProcess( 'npm', [ 'run', 'output:worker:build' ], directory, env, join( logDirectory, 'build.log' ) );
    processes.push( build );
    const built = await Promise.race( [ build.result, once( signal, 'abort' ).then( () => signal.throwIfAborted() ) ] );
    if ( !built || built.code !== 0 ) {
      throw new Error( `Workflow build failed (${built ? describeExit( built ) : 'interrupted'}).` );
    }

    const port = await choosePort();
    signal.throwIfAborted();
    const address = `${HOST}:${port}`;
    ownProcess( startProcess( 'temporal', [
      'server', 'start-dev', '--headless', '--ip', HOST, '--port', String( port ), '--namespace', namespace
    ], logDirectory, env, join( logDirectory, 'temporal.log' ) ), 'Temporal CLI (install the temporal executable if it is missing)' );
    state.connection = Connection.lazy( { address, channelArgs: { 'grpc.enable_http_proxy': 0 } } );
    const connection = state.connection;
    await connection.withAbortSignal( signal, () => waitForTemporal( connection, namespace, signal ) );

    const workerEnv: NodeJS.ProcessEnv = {
      ...env, TEMPORAL_ADDRESS: address, TEMPORAL_NAMESPACE: namespace, OUTPUT_CATALOG_ID: catalogId,
      NODE_ENV: 'development', OUTPUT_TRACE_REMOTE_ON: 'false', OUTPUT_OTEL_ENABLED: 'false'
    };
    delete workerEnv.TEMPORAL_API_KEY;
    delete workerEnv.TEMPORAL_GRPC_PROXY;
    signal.throwIfAborted();
    ownProcess( startProcess( workerBin, [], directory, workerEnv, join( logDirectory, 'worker.log' ) ), 'Output worker' );
    const client = new Client( { namespace, connection } );

    return await connection.withAbortSignal( signal, async () => {
      const { workflows } = await readCatalog( client, catalogId, signal );
      const workflow = workflows.find( entry => entry.name === options.workflowName || entry.aliases?.includes( options.workflowName ) );
      if ( !workflow?.path ) {
        throw new Error( `Workflow "${options.workflowName}" is not registered in the local project.` );
      }
      const resolved = hasScenario ? await resolveInput( { ...options, workflowPath: workflow.path } ) : input;
      return executeWorkflow( client, catalogId, workflow.name, resolved, logDirectory );
    } );
  } catch ( error ) {
    const cause = signal.aborted ? signal.reason : error;
    if ( cause instanceof CLIError ) {
      throw cause;
    }
    throw new Error( `${cause instanceof Error ? cause.message : String( cause )}\nLocal run logs: ${logDirectory}`, { cause } );
  } finally {
    state.stopping = true;
    clearTimeout( deadline );
    controller.abort();
    try {
      await state.connection?.close();
    } finally {
      try {
        for ( const child of processes.reverse() ) {
          await stopProcess( child );
        }
      } finally {
        process.removeListener( 'SIGINT', interrupt );
        process.removeListener( 'SIGTERM', interrupt );
        if ( state.lock ) {
          await rmdir( state.lock );
        }
      }
    }
  }
}

/* eslint-disable @typescript-eslint/no-explicit-any */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import * as projectScaffold from '#services/project_scaffold.js';
import { UserCancelledError } from '#types/errors.js';
import Init, { buildInitSteps } from './init.js';

const allSteps = { checkDeps: true, credentialsKey: true, configureEnv: true, dotenv: true, agents: true, install: true, git: true };
const scaffoldOnlySteps = { checkDeps: false, credentialsKey: false, configureEnv: false, dotenv: true, agents: false, install: false, git: false };

describe( 'init command', () => {
  beforeEach( () => {
    vi.spyOn( projectScaffold, 'runInit' ).mockResolvedValue( undefined );
  } );

  afterEach( () => {
    vi.restoreAllMocks();
  } );

  describe( 'buildInitSteps', () => {
    it( 'uses the full default steps when no skip flags are set', () => {
      expect( buildInitSteps( { 'skip-env': false, 'skip-git': false, 'scaffold-only': false } ) )
        .toEqual( allSteps );
    } );

    it( 'turns off configureEnv and git for the matching skip flags', () => {
      expect( buildInitSteps( { 'skip-env': true, 'skip-git': true, 'scaffold-only': false } ) ).toEqual( {
        ...allSteps,
        configureEnv: false,
        git: false
      } );
    } );

    it( 'uses the scaffold-only preset and ignores skip flags', () => {
      expect( buildInitSteps( { 'skip-env': true, 'skip-git': true, 'scaffold-only': true } ) )
        .toEqual( scaffoldOnlySteps );
    } );
  } );

  describe( 'command structure', () => {
    it( 'should have correct description', () => {
      expect( Init.description ).toBeDefined();
      expect( Init.description ).toContain( 'scaffold' );
    } );

    it( 'should have correct examples', () => {
      expect( Init.examples ).toBeDefined();
      expect( Array.isArray( Init.examples ) ).toBe( true );
      expect( Init.examples.length ).toBeGreaterThan( 0 );
    } );

    it( 'should have an optional folderName argument', () => {
      expect( Init.args ).toBeDefined();
      expect( Init.args.folderName ).toBeDefined();
      expect( Init.args.folderName.required ).toBe( false );
    } );
  } );

  describe( 'command execution', () => {
    const createTestCommand = (
      args: string[] = [],
      flags: Record<string, unknown> = {},
      parsedArgs: Record<string, unknown> = {}
    ) => {
      const cmd = new Init( args, {} as any );
      cmd.log = vi.fn();
      cmd.warn = vi.fn();
      cmd.error = vi.fn() as any;
      Object.defineProperty( cmd, 'parse', {
        value: vi.fn().mockResolvedValue( {
          args: { folderName: undefined, ...parsedArgs },
          flags: { 'skip-env': false, 'skip-git': false, 'scaffold-only': false, ...flags }
        } ),
        configurable: true
      } );
      return cmd;
    };

    it( 'should be instantiable', () => {
      const cmd = createTestCommand();
      expect( cmd ).toBeInstanceOf( Init );
    } );

    it( 'should have a run method', () => {
      const cmd = createTestCommand();
      expect( cmd.run ).toBeDefined();
      expect( typeof cmd.run ).toBe( 'function' );
    } );

    it( 'should call runInit with default steps and no folder name', async () => {
      const cmd = createTestCommand();
      await cmd.run();

      expect( projectScaffold.runInit ).toHaveBeenCalledWith( {
        folderName: undefined,
        steps: allSteps
      } );
    } );

    it( 'should handle UserCancelledError', async () => {
      const error = new UserCancelledError();
      vi.mocked( projectScaffold.runInit ).mockRejectedValue( error );

      const cmd = createTestCommand();
      await cmd.run();

      expect( cmd.log ).toHaveBeenCalledWith( 'Init cancelled by user.' );
      expect( cmd.error ).not.toHaveBeenCalled();
    } );

    it( 'should handle other errors by passing error message', async () => {
      // runInit now handles cleanup internally and throws Error with message
      const testError = new Error( 'Failed to create project' );
      vi.mocked( projectScaffold.runInit ).mockRejectedValue( testError );

      const cmd = createTestCommand();
      await cmd.run();

      expect( cmd.error ).toHaveBeenCalledWith( 'Failed to create project' );
    } );

    it( 'should pass error message to this.error', async () => {
      const testError = new Error( 'Folder already exists' );
      vi.mocked( projectScaffold.runInit ).mockRejectedValue( testError );

      const cmd = createTestCommand();
      await cmd.run();

      expect( cmd.error ).toHaveBeenCalledWith( 'Folder already exists' );
    } );

    it( 'should successfully complete project creation', async () => {
      const cmd = createTestCommand();
      await cmd.run();

      expect( projectScaffold.runInit ).toHaveBeenCalled();
      expect( cmd.error ).not.toHaveBeenCalled();
    } );

    it( 'should pass skip-env as configureEnv: false', async () => {
      const cmd = createTestCommand( [], { 'skip-env': true } );
      await cmd.run();

      expect( projectScaffold.runInit ).toHaveBeenCalledWith( {
        folderName: undefined,
        steps: { ...allSteps, configureEnv: false }
      } );
    } );

    it( 'should pass skip-git as git: false', async () => {
      const cmd = createTestCommand( [], { 'skip-git': true } );
      await cmd.run();

      expect( projectScaffold.runInit ).toHaveBeenCalledWith( {
        folderName: undefined,
        steps: { ...allSteps, git: false }
      } );
    } );

    it( 'passes scaffold-only steps and folder name to runInit', async () => {
      const cmd = createTestCommand( [], { 'scaffold-only': true }, { folderName: 'my-project' } );
      await cmd.run();

      expect( projectScaffold.runInit ).toHaveBeenCalledWith( {
        folderName: 'my-project',
        steps: scaffoldOnlySteps
      } );
    } );

    it( 'requires a folder name for scaffold-only', async () => {
      const cmd = createTestCommand( [], { 'scaffold-only': true } );
      cmd.error = vi.fn( ( msg: string ) => {
        throw new Error( msg );
      } ) as any;

      await expect( cmd.run() ).rejects.toThrow( '--scaffold-only requires a folder name.' );
      expect( cmd.error ).toHaveBeenCalledTimes( 1 );
      expect( projectScaffold.runInit ).not.toHaveBeenCalled();
    } );

    it( 'should pass folder name to runInit when provided', async () => {
      const cmd = createTestCommand( [], {}, { folderName: 'my-project' } );
      await cmd.run();

      expect( projectScaffold.runInit ).toHaveBeenCalledWith( {
        folderName: 'my-project',
        steps: allSteps
      } );
    } );
  } );
} );

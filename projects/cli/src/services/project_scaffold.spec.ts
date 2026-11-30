import { describe, it, expect, vi, beforeEach } from 'vitest';
import { getProjectConfig, checkDependencies, createSigintHandler, runInit } from './project_scaffold.js';
import { UserCancelledError } from '#types/errors.js';

// Mock the framework version utility
vi.mock( '#utils/framework_version.js', () => ( {
  getFrameworkVersion: vi.fn().mockResolvedValue( {
    framework: '0.1.1'
  } )
} ) );

// Mock other dependencies
vi.mock( '#utils/prompt.js', () => ( {
  input: vi.fn(),
  confirm: vi.fn()
} ) );

vi.mock( '#utils/file_system.js' );
vi.mock( '#utils/process.js' );
vi.mock( './credentials_service.js', () => ( {
  initCredentialsAtPath: vi.fn()
} ) );
vi.mock( './credentials_configurator.js', () => ( {
  configureCredentials: vi.fn().mockResolvedValue( false )
} ) );
vi.mock( 'node:fs/promises', () => ( {
  default: {
    mkdir: vi.fn().mockResolvedValue( undefined ),
    writeFile: vi.fn().mockResolvedValue( undefined ),
    copyFile: vi.fn().mockResolvedValue( undefined )
  }
} ) );
vi.mock( './template_processor.js' );
vi.mock( './coding_agents.js' );
vi.mock( '#services/docker.js', () => ( {
  isDockerInstalled: vi.fn().mockReturnValue( true )
} ) );
vi.mock( '#utils/claude.js', () => ( {
  isClaudeCliAvailable: vi.fn().mockReturnValue( true )
} ) );
vi.mock( './messages.js', () => ( {
  getProjectSuccessMessage: vi.fn().mockReturnValue( '' )
} ) );

vi.mock( '@oclif/core', () => ( {
  ux: {
    stdout: vi.fn(),
    warn: vi.fn()
  }
} ) );

describe( 'project_scaffold', () => {
  beforeEach( () => {
    vi.clearAllMocks();
  } );

  describe( 'getProjectConfig', () => {
    it( 'should skip all prompts when folderName is provided', async () => {
      const { input } = await import( '#utils/prompt.js' );

      const config = await getProjectConfig( 'my-project' );

      expect( config.folderName ).toBe( 'my-project' );
      expect( config.projectName ).toBe( 'my-project' );
      expect( input ).not.toHaveBeenCalled();
    } );

    it( 'should auto-generate description when folderName provided', async () => {
      const config = await getProjectConfig( 'test-folder' );

      expect( config.description ).toBe( 'AI Agents & Workflows built with Output.ai for test-folder' );
    } );

    it( 'should prompt for project name and folder name when not provided', async () => {
      const { input } = await import( '#utils/prompt.js' );
      vi.mocked( input )
        .mockResolvedValueOnce( 'Test Project' )
        .mockResolvedValueOnce( 'test-project' );

      const config = await getProjectConfig();

      expect( config.projectName ).toBe( 'Test Project' );
      expect( config.folderName ).toBe( 'test-project' );
      expect( config.description ).toBe( 'AI Agents & Workflows built with Output.ai for test-project' );
      expect( input ).toHaveBeenCalledTimes( 2 );
    } );
  } );

  describe( 'checkDependencies', () => {
    it( 'should not prompt when all dependencies are available', async () => {
      const { isDockerInstalled } = await import( '#services/docker.js' );
      const { isClaudeCliAvailable } = await import( '#utils/claude.js' );
      const { confirm } = await import( '#utils/prompt.js' );

      vi.mocked( isDockerInstalled ).mockReturnValue( true );
      vi.mocked( isClaudeCliAvailable ).mockReturnValue( true );

      await checkDependencies();

      expect( confirm ).not.toHaveBeenCalled();
    } );

    it( 'should prompt user when docker is missing', async () => {
      const { isDockerInstalled } = await import( '#services/docker.js' );
      const { isClaudeCliAvailable } = await import( '#utils/claude.js' );
      const { confirm } = await import( '#utils/prompt.js' );

      vi.mocked( isDockerInstalled ).mockReturnValue( false );
      vi.mocked( isClaudeCliAvailable ).mockReturnValue( true );
      vi.mocked( confirm ).mockResolvedValue( true );

      await checkDependencies();

      expect( confirm ).toHaveBeenCalledWith(
        expect.objectContaining( {
          message: expect.stringContaining( 'proceed' )
        } )
      );
    } );

    it( 'should throw UserCancelledError when user declines to proceed', async () => {
      const { isDockerInstalled } = await import( '#services/docker.js' );
      const { isClaudeCliAvailable } = await import( '#utils/claude.js' );
      const { confirm } = await import( '#utils/prompt.js' );

      vi.mocked( isDockerInstalled ).mockReturnValue( false );
      vi.mocked( isClaudeCliAvailable ).mockReturnValue( true );
      vi.mocked( confirm ).mockResolvedValue( false );

      await expect( checkDependencies() ).rejects.toThrow( UserCancelledError );
    } );
  } );

  describe( 'runInit', () => {
    it( 'writes only project files, the credentials template and .env for scaffold-only steps', async () => {
      const fs = ( await import( 'node:fs/promises' ) ).default;
      const { confirm } = await import( '#utils/prompt.js' );
      const { isDockerInstalled } = await import( '#services/docker.js' );
      const { executeCommandWithMessages } = await import( '#utils/process.js' );
      const { initCredentialsAtPath } = await import( './credentials_service.js' );
      const { configureCredentials } = await import( './credentials_configurator.js' );
      const { getTemplateFiles } = await import( './template_processor.js' );
      const { getProjectSuccessMessage } = await import( './messages.js' );
      vi.mocked( getTemplateFiles ).mockResolvedValue( [] );

      await runInit( {
        folderName: 'my-project',
        steps: { checkDeps: false, credentialsKey: false, configureEnv: false, dotenv: true, agents: false, install: false, git: false }
      } );

      expect( fs.writeFile ).toHaveBeenCalledWith(
        expect.stringContaining( 'credentials.yml.template' ),
        expect.any( String ),
        'utf-8'
      );
      expect( isDockerInstalled ).not.toHaveBeenCalled();
      expect( initCredentialsAtPath ).not.toHaveBeenCalled();
      expect( configureCredentials ).not.toHaveBeenCalled();
      expect( fs.copyFile ).toHaveBeenCalledWith(
        expect.stringContaining( '.env.example' ),
        expect.stringMatching( /\.env$/ )
      );
      expect( executeCommandWithMessages ).not.toHaveBeenCalled();
      expect( confirm ).not.toHaveBeenCalled();
      expect( getProjectSuccessMessage ).toHaveBeenCalledWith( 'my-project', false, false, false );
    } );
  } );

  describe( 'SIGINT handler', () => {
    it( 'should show cleanup message when project folder was created', async () => {
      const { ux } = await import( '@oclif/core' );

      const handler = createSigintHandler( '/test/project', true );

      const exitSpy = vi.spyOn( process, 'exit' ).mockImplementation( () => undefined as never );

      handler();

      expect( ux.warn ).toHaveBeenCalledWith(
        expect.stringContaining( '/test/project' )
      );
      expect( ux.warn ).toHaveBeenCalledWith(
        expect.stringContaining( 'rm -rf' )
      );
      expect( exitSpy ).toHaveBeenCalledWith( 130 );

      exitSpy.mockRestore();
    } );

    it( 'should exit immediately without warning when folder not created', async () => {
      const { ux } = await import( '@oclif/core' );

      const handler = createSigintHandler( '/nonexistent', false );

      const exitSpy = vi.spyOn( process, 'exit' ).mockImplementation( () => undefined as never );

      handler();

      expect( ux.warn ).not.toHaveBeenCalled();
      expect( exitSpy ).toHaveBeenCalledWith( 130 );

      exitSpy.mockRestore();
    } );

    it( 'should exit with code 130 (SIGINT convention)', async () => {
      const handler = createSigintHandler( '/test/project', true );

      const exitSpy = vi.spyOn( process, 'exit' ).mockImplementation( () => undefined as never );

      handler();

      expect( exitSpy ).toHaveBeenCalledWith( 130 );

      exitSpy.mockRestore();
    } );
  } );
} );

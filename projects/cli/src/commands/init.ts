import { Args, Command, Flags } from '@oclif/core';
import { UserCancelledError } from '#types/errors.js';
import { runInit, type InitSteps } from '#services/project_scaffold.js';
import { getErrorMessage } from '#utils/error_utils.js';

/** Full interactive init (default CLI path). */
export const DEFAULT_INIT_STEPS: InitSteps = {
  checkDeps: true,
  credentialsKey: true,
  configureEnv: true,
  dotenv: true,
  agents: true,
  install: true,
  git: true
};

/** Files and credentials template only (agents / CI). */
export const SCAFFOLD_ONLY_INIT_STEPS: InitSteps = {
  checkDeps: false,
  credentialsKey: false,
  configureEnv: false,
  dotenv: false,
  agents: false,
  install: false,
  git: false
};

/**
 * Maps CLI init flags to {@link InitSteps}. Existing skip flags stay; scaffold-only is a preset.
 */
export const buildInitSteps = ( flags: {
  'skip-env': boolean;
  'skip-git': boolean;
  'scaffold-only': boolean;
} ): InitSteps => {
  if ( flags['scaffold-only'] ) {
    return SCAFFOLD_ONLY_INIT_STEPS;
  }

  return {
    ...DEFAULT_INIT_STEPS,
    configureEnv: !flags['skip-env'],
    git: !flags['skip-git']
  };
};

export default class Init extends Command {
  static description = 'Initialize a new Output project by scaffolding the complete project structure';

  static examples = [
    '<%= config.bin %> <%= command.id %>',
    '<%= config.bin %> <%= command.id %> my-workflow-project',
    '<%= config.bin %> <%= command.id %> my-workflow-project --scaffold-only'
  ];

  static args = {
    folderName: Args.string( {
      description: 'Optional folder name for the project (skips folder name prompt)',
      required: false
    } )
  };

  static flags = {
    'skip-env': Flags.boolean( {
      description: 'Skip interactive environment variable configuration',
      default: false
    } ),
    'skip-git': Flags.boolean( {
      description: 'Skip git repository initialization',
      default: false
    } ),
    'scaffold-only': Flags.boolean( {
      description: 'Write project files without installing dependencies or setting up tools. Requires a folder name.',
      default: false
    } )
  };

  async run(): Promise<void> {
    try {
      const { args, flags } = await this.parse( Init );

      if ( flags['scaffold-only'] && !args.folderName ) {
        this.error( '--scaffold-only requires a folder name.' );
        return;
      }

      await runInit( {
        folderName: args.folderName,
        steps: buildInitSteps( flags )
      } );
    } catch ( error: unknown ) {
      if ( error instanceof UserCancelledError ) {
        this.log( error.message );
        return;
      }

      // runInit handles cleanup internally and throws Error with message
      this.error( getErrorMessage( error ) );
    }
  }
}

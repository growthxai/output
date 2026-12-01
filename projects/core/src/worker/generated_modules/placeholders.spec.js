import { describe, it, expect } from 'vitest';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { bundleWorkflowCode } from '@temporalio/worker';

const __dirname = dirname( fileURLToPath( import.meta.url ) );

const createLogger = () => {
  const errors = [];
  const ignore = () => {};
  return { errors, logger: { log: ignore, trace: ignore, debug: ignore, info: ignore, warn: ignore, error: message => errors.push( message ) } };
};

describe( 'generated module placeholders', () => {
  it.each( [ 'workflows_entrypoint.js', 'activity_options.js', 'workflow_options.js' ] )( 'fails the bundle when %s is bundled as is', async file => {
    const { errors, logger } = createLogger();

    await expect( bundleWorkflowCode( { workflowsPath: join( __dirname, file ), logger } ) ).rejects.toThrow();

    expect( errors.join( '\n' ) ).toContain( '#fake-import/generated-module-placeholder-bundled-without-its-content' );
  }, 30_000 );
} );

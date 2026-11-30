import { createChildLogger } from '#logger';
import { loadGlobal, resolveCredentialRefs } from './credentials.js';
import { isDefaultProvider } from './provider_registry.js';

const log = createChildLogger( 'Credentials' );

export const init = () => {
  // Custom providers may hit the network; skip eager load so boot stays local/fast.
  if ( isDefaultProvider() ) {
    loadGlobal();
  }
  const vars = resolveCredentialRefs();
  log.info( 'Resolved credential env vars', { vars } );
};

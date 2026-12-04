import { createChildLogger } from '#logger';
import { serializeError } from '#helpers/error_serializer';

const pendingHooks = new Map();

const log = createChildLogger( 'Hooks' );

/**
 * Invokes a hook function within a try catch and log the error.
 *
 * @param {Function} fn
 * @param {any} args - Args to invoke the function with
 * @param {string} hookName - hookName to identify this hook function in the logs
 */
export const callHookCb = ( fn, args, hookName ) => {
  const promise = Promise.resolve()
    .then( () => fn( args ) )
    .catch( e => log.error( `${hookName} hook error`, { error: serializeError( e ) } ) )
    .finally( () => pendingHooks.delete( promise ) );
  pendingHooks.set( promise, { name: hookName, calledAt: performance.now() } );
  return promise;
};

/**
 * Await all pending hooks to flush for a certain time
 * @param {number} timeoutMs - How long to await the pending hooks before giving up
 */
export const flushPendingHooks = async timeoutMs => {
  const state = { timeout: null };
  try {
    const flushed = await Promise.race( [
      Promise.allSettled( pendingHooks.keys() ).then( _ => true ),
      new Promise( r => state.timeout = setTimeout( () => r( false ), timeoutMs ) )
    ] );
    if ( !flushed ) {
      log.warn( 'Some hook callbacks exceeded the timeout and will not be awaited', { count: pendingHooks.size } );
    }
  } finally {
    clearTimeout( state.timeout );
  }
};

export const getPendingHooksSummary = () => {
  const now = performance.now();
  const statsByName = new Map();
  for ( const { name, calledAt } of pendingHooks.values() ) {
    const prev = statsByName.get( name );
    const duration = now - calledAt;
    statsByName.set( name, prev ?
      { count: prev.count + 1, sum: prev.sum + duration, max: Math.max( prev.max, duration ) } :
      { count: 1, sum: duration, max: duration } );
  }

  const { perName, sum } = statsByName.entries().toArray().reduce( ( stats, [ name, { count, sum, max } ] ) => {
    stats.sum += sum;
    stats.perName[name] = { count, averageAgeMs: Math.floor( sum / count ), oldestAgeMs: Math.floor( max ) };
    return stats;
  }, { sum: 0, perName: {} } );

  const count = pendingHooks.size;
  return {
    count,
    averageAgeMs: count > 0 ? Math.floor( sum / count ) : null,
    oldestAgeMs: count > 0 ? Math.floor( now - pendingHooks.values().next().value.calledAt ) : null,
    perName
  };
};

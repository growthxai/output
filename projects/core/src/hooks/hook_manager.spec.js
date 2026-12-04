import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const logMock = vi.hoisted( () => ( { error: vi.fn(), warn: vi.fn() } ) );

vi.mock( '#logger', () => ( { createChildLogger: () => logMock } ) );

// Pending hooks live in module state, so each test loads a fresh module.
const loadPendingHooks = async () => {
  vi.resetModules();
  return import( './hook_manager.js' );
};

const createDeferred = () => {
  const deferred = { resolve: null };
  deferred.promise = new Promise( resolve => {
    deferred.resolve = resolve;
  } );
  return deferred;
};

const neverSettle = () => new Promise( () => {} );

describe( 'hooks/hook_manager', () => {
  beforeEach( () => {
    vi.clearAllMocks();
  } );

  afterEach( () => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  } );

  describe( 'callHookCb', () => {
    it( 'invokes the hook with the args', async () => {
      const { callHookCb } = await loadPendingHooks();
      const hook = vi.fn().mockResolvedValue( undefined );

      await callHookCb( hook, { foo: 'bar' }, 'onActivityEnd' );

      expect( hook ).toHaveBeenCalledWith( { foo: 'bar' } );
    } );

    it( 'logs a hook error with the hook name instead of rejecting', async () => {
      const { callHookCb } = await loadPendingHooks();
      const hook = vi.fn().mockRejectedValue( new Error( 'boom' ) );

      await expect( callHookCb( hook, {}, 'onLLMRequest' ) ).resolves.toBeUndefined();

      expect( logMock.error ).toHaveBeenCalledWith( 'onLLMRequest hook error', {
        error: expect.objectContaining( { name: 'Error', message: 'boom' } )
      } );
    } );

    it( 'tracks the hook while it runs and stops tracking it once it settles', async () => {
      const { callHookCb, getPendingHooksSummary } = await loadPendingHooks();
      const deferred = createDeferred();

      const promise = callHookCb( () => deferred.promise, {}, 'onActivityEnd' );
      expect( getPendingHooksSummary().count ).toBe( 1 );

      deferred.resolve();
      await promise;
      expect( getPendingHooksSummary().count ).toBe( 0 );
    } );

    it( 'stops tracking a hook that failed', async () => {
      const { callHookCb, getPendingHooksSummary } = await loadPendingHooks();

      await callHookCb( () => {
        throw new Error( 'boom' );
      }, {}, 'onActivityEnd' );

      expect( getPendingHooksSummary().count ).toBe( 0 );
    } );
  } );

  describe( 'flushPendingHooks', () => {
    it( 'waits for pending hooks to settle', async () => {
      const { callHookCb, flushPendingHooks } = await loadPendingHooks();
      const deferred = createDeferred();
      callHookCb( () => deferred.promise, {}, 'onActivityEnd' );

      const flushPromise = flushPendingHooks( 5000 );
      const state = { flushed: false };
      flushPromise.then( () => {
        state.flushed = true;
      } );

      await new Promise( resolve => setImmediate( resolve ) );
      expect( state.flushed ).toBe( false );

      deferred.resolve();
      await flushPromise;
      expect( state.flushed ).toBe( true );
    } );

    it( 'stops waiting after the timeout', async () => {
      vi.useFakeTimers();
      const { callHookCb, flushPendingHooks } = await loadPendingHooks();
      callHookCb( neverSettle, {}, 'onActivityEnd' );

      const flushPromise = flushPendingHooks( 5000 );
      await vi.advanceTimersByTimeAsync( 5000 );

      await expect( flushPromise ).resolves.toBeUndefined();
    } );

    it( 'logs the number of hooks that exceeded the timeout', async () => {
      vi.useFakeTimers();
      const { callHookCb, flushPendingHooks } = await loadPendingHooks();
      callHookCb( neverSettle, {}, 'onActivityEnd' );
      callHookCb( neverSettle, {}, 'onActivityEnd' );

      const flushPromise = flushPendingHooks( 5000 );
      await vi.advanceTimersByTimeAsync( 5000 );
      await flushPromise;

      expect( logMock.warn ).toHaveBeenCalledWith( expect.any( String ), { count: 2 } );
    } );
  } );

  describe( 'getPendingHooksSummary', () => {
    const nowMock = { value: 0 };

    beforeEach( () => {
      vi.spyOn( performance, 'now' ).mockImplementation( () => nowMock.value );
    } );

    const callHookAt = ( callHookCb, hookName, calledAt, hook = neverSettle ) => {
      nowMock.value = calledAt;
      return callHookCb( hook, {}, hookName );
    };

    it( 'reports null ages when no hook is pending', async () => {
      const { getPendingHooksSummary } = await loadPendingHooks();

      expect( getPendingHooksSummary() ).toEqual( {
        count: 0,
        averageAgeMs: null,
        oldestAgeMs: null,
        perName: {}
      } );
    } );

    it( 'reports the count, average age, and oldest age overall and per hook name', async () => {
      const { callHookCb, getPendingHooksSummary } = await loadPendingHooks();
      callHookAt( callHookCb, 'onLLMRequest', 100 );
      callHookAt( callHookCb, 'onHttpCost', 700.5 );
      callHookAt( callHookCb, 'onLLMRequest', 400 );
      nowMock.value = 1000;

      expect( getPendingHooksSummary() ).toEqual( {
        count: 3,
        averageAgeMs: 599,
        oldestAgeMs: 900,
        perName: {
          onLLMRequest: { count: 2, averageAgeMs: 750, oldestAgeMs: 900 },
          onHttpCost: { count: 1, averageAgeMs: 299, oldestAgeMs: 299 }
        }
      } );
    } );

    it( 'drops a hook from the summary once it settles', async () => {
      const { callHookCb, getPendingHooksSummary } = await loadPendingHooks();
      const oldest = createDeferred();
      const oldestPromise = callHookAt( callHookCb, 'onLLMRequest', 100, () => oldest.promise );
      callHookAt( callHookCb, 'onHttpCost', 800 );

      oldest.resolve();
      await oldestPromise;
      nowMock.value = 1000;

      expect( getPendingHooksSummary() ).toEqual( {
        count: 1,
        averageAgeMs: 200,
        oldestAgeMs: 200,
        perName: {
          onHttpCost: { count: 1, averageAgeMs: 200, oldestAgeMs: 200 }
        }
      } );
    } );
  } );
} );

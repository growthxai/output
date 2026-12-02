import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const logMock = vi.hoisted( () => ( { warn: vi.fn() } ) );

vi.mock( '#logger', () => ( { createChildLogger: () => logMock } ) );

import { flushPendingHooks, getHookBacklog, pendingHooks } from './pending_hooks.js';

describe( 'pending hooks', () => {
  beforeEach( () => {
    pendingHooks.clear();
    vi.clearAllMocks();
  } );

  afterEach( () => {
    pendingHooks.clear();
    vi.useRealTimers();
  } );

  it( 'measures the age of the oldest hook still pending', () => {
    vi.useFakeTimers();
    const first = new Promise( () => {} );
    const second = new Promise( () => {} );
    pendingHooks.set( first, performance.now() );
    vi.advanceTimersByTime( 20 );
    pendingHooks.set( second, performance.now() );
    vi.advanceTimersByTime( 15 );

    expect( getHookBacklog() ).toEqual( { pending: 2, oldestAgeMs: 35 } );
    pendingHooks.delete( first );
    expect( getHookBacklog() ).toEqual( { pending: 1, oldestAgeMs: 15 } );
    pendingHooks.delete( second );
    expect( getHookBacklog() ).toEqual( { pending: 0, oldestAgeMs: 0 } );
  } );

  it( 'waits for pending hooks to settle', async () => {
    const deferred = { resolve: null };
    const hookPromise = new Promise( resolve => {
      deferred.resolve = resolve;
    } );
    pendingHooks.set( hookPromise, performance.now() );

    const flushPromise = flushPendingHooks( 5000 );
    const state = { flushed: false };
    flushPromise.then( () => {
      state.flushed = true;
    } );

    await Promise.resolve();
    expect( state.flushed ).toBe( false );

    deferred.resolve();
    await flushPromise;
    expect( state.flushed ).toBe( true );
  } );

  it( 'stops waiting after the timeout', async () => {
    vi.useFakeTimers();
    pendingHooks.set( new Promise( () => {} ), performance.now() );

    const flushPromise = flushPendingHooks( 5000 );
    await vi.advanceTimersByTimeAsync( 5000 );

    await expect( flushPromise ).resolves.toBeUndefined();
  } );

  it( 'logs the number of hooks that exceeded the timeout', async () => {
    vi.useFakeTimers();
    pendingHooks.set( new Promise( () => {} ), performance.now() );
    pendingHooks.set( new Promise( () => {} ), performance.now() );

    const flushPromise = flushPendingHooks( 5000 );
    await vi.advanceTimersByTimeAsync( 5000 );
    await flushPromise;

    expect( logMock.warn ).toHaveBeenCalledWith( expect.any( String ), { count: 2 } );
  } );
} );

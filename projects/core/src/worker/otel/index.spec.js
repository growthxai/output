import { beforeEach, describe, expect, it, vi } from 'vitest';

const { loadVarsMock, createOtelInterfaceMock, BlankInterfaceMock, logMock } = vi.hoisted( () => ( {
  loadVarsMock: vi.fn(),
  createOtelInterfaceMock: vi.fn(),
  BlankInterfaceMock: class {},
  logMock: { info: vi.fn() }
} ) );

vi.mock( '#logger', () => ( { createChildLogger: () => logMock } ) );
vi.mock( '../config_provider.js', () => ( { loadVars: loadVarsMock } ) );
vi.mock( './setup.js', () => ( { createOtelInterface: createOtelInterfaceMock } ) );
vi.mock( './interface.js', () => ( { InstrumentationInterface: BlankInterfaceMock } ) );

const importModule = () => import( './index.js' );

describe( 'otel/index', () => {
  beforeEach( () => {
    vi.resetModules();
    vi.clearAllMocks();
  } );

  it( 'returns the blank interface before setup, so build-only runs and early startup failures still work', async () => {
    const { getInstrumentation } = await importModule();

    expect( getInstrumentation() ).toBeInstanceOf( BlankInterfaceMock );
  } );

  it( 'creates the OpenTelemetry interface when enabled', async () => {
    const otelInterface = { flush: vi.fn() };
    loadVarsMock.mockReturnValue( { otelEnabled: true } );
    createOtelInterfaceMock.mockReturnValue( otelInterface );
    const { setupInstrumentation, getInstrumentation } = await importModule();

    await setupInstrumentation();

    expect( loadVarsMock ).toHaveBeenCalledWith( 'otelEnabled' );
    expect( createOtelInterfaceMock ).toHaveBeenCalledOnce();
    expect( getInstrumentation() ).toBe( otelInterface );
    expect( logMock.info ).not.toHaveBeenCalled();
  } );

  it( 'uses the blank interface when disabled', async () => {
    loadVarsMock.mockReturnValue( { otelEnabled: false } );
    const { setupInstrumentation, getInstrumentation } = await importModule();

    await setupInstrumentation();

    expect( createOtelInterfaceMock ).not.toHaveBeenCalled();
    expect( getInstrumentation() ).toBeInstanceOf( BlankInterfaceMock );
    expect( logMock.info ).toHaveBeenCalledWith( 'OTEL disabled' );
  } );

  it( 'propagates errors from loading the config, keeping the blank interface', async () => {
    loadVarsMock.mockImplementation( () => {
      throw new Error( 'invalid env' );
    } );
    const { setupInstrumentation, getInstrumentation } = await importModule();

    await expect( setupInstrumentation() ).rejects.toThrow( 'invalid env' );
    expect( getInstrumentation() ).toBeInstanceOf( BlankInterfaceMock );
  } );
} );

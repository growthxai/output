import { beforeEach, describe, expect, it, vi } from 'vitest';

const { configValues, connectMock, logMock } = vi.hoisted( () => ( {
  configValues: {},
  connectMock: vi.fn(),
  logMock: { info: vi.fn() }
} ) );

vi.mock( './config_provider.js', () => ( {
  loadVars: ( ...names ) => Object.fromEntries( names.map( name => [ name, configValues[name] ] ) )
} ) );
vi.mock( '#logger', () => ( { createChildLogger: () => logMock } ) );
vi.mock( '@temporalio/worker', () => ( { NativeConnection: { connect: connectMock } } ) );

import { createConnection } from './create_connection.js';

const connection = { name: 'connection' };

describe( 'worker/create_connection', () => {
  beforeEach( () => {
    vi.clearAllMocks();
    connectMock.mockResolvedValue( connection );
    Object.assign( configValues, { temporalAddress: 'localhost:7233', temporalApiKey: undefined, temporalGrpcProxy: undefined } );
  } );

  it( 'connects to the configured address without TLS or proxy by default', async () => {
    await expect( createConnection() ).resolves.toBe( connection );

    expect( connectMock ).toHaveBeenCalledWith( { address: 'localhost:7233', tls: false, apiKey: undefined, proxy: undefined } );
    expect( logMock.info ).not.toHaveBeenCalled();
  } );

  it( 'enables TLS when an api key is set', async () => {
    configValues.temporalApiKey = 'secret';

    await createConnection();

    expect( connectMock ).toHaveBeenCalledWith( expect.objectContaining( { apiKey: 'secret', tls: true } ) );
  } );

  it( 'routes the connection through the configured gRPC proxy', async () => {
    configValues.temporalGrpcProxy = 'proxy:1234';

    await createConnection();

    expect( connectMock ).toHaveBeenCalledWith( expect.objectContaining( {
      proxy: { type: 'http-connect', targetHost: 'proxy:1234' }
    } ) );
    expect( logMock.info ).toHaveBeenCalledWith( 'Using gRPC proxy', { targetHost: 'proxy:1234' } );
  } );

  it( 'rejects when the connection fails', async () => {
    connectMock.mockRejectedValue( new Error( 'ConnectionRefused' ) );

    await expect( createConnection() ).rejects.toThrow( 'ConnectionRefused' );
  } );
} );

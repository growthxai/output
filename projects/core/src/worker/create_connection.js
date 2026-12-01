import { NativeConnection } from '@temporalio/worker';
import { createChildLogger } from '#logger';
import { loadVars } from './config_provider.js';

const log = createChildLogger( 'Temporal Connection' );

export const createConnection = () => {
  const { temporalAddress: address, temporalApiKey: apiKey, temporalGrpcProxy: grpcProxy } = loadVars(
    'temporalAddress',
    'temporalApiKey',
    'temporalGrpcProxy'
  );
  const proxy = grpcProxy ? { type: 'http-connect', targetHost: grpcProxy } : undefined;
  if ( proxy ) {
    log.info( 'Using gRPC proxy', { targetHost: grpcProxy } );
  }
  return NativeConnection.connect( { address, tls: Boolean( apiKey ), apiKey, proxy } );
};

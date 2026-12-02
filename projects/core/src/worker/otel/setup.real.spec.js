import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { createServer } from 'node:http';
import { createOtelInterface } from './setup.js';

const { logMock } = vi.hoisted( () => ( { logMock: { warn: vi.fn(), error: vi.fn() } } ) );

vi.mock( '#logger', () => ( { createChildLogger: () => logMock } ) );

const requests = [];
const server = createServer( ( req, res ) => {
  const chunks = [];
  req.on( 'data', chunk => chunks.push( chunk ) );
  req.on( 'end', () => {
    requests.push( { method: req.method, url: req.url, headers: req.headers, body: Buffer.concat( chunks ) } );
    res.writeHead( 200, { 'content-type': 'application/x-protobuf' } ).end();
  } );
} );

/**
 * Splits a protobuf message into its values by field number. Length-delimited values, such as strings and nested messages, stay as buffers.
 *
 * @param {Buffer} buffer
 * @returns {Record<number, Array<number|Buffer>>}
 */
const readProtobufFields = buffer => {
  const fields = {};
  const cursor = { offset: 0 };
  const readVarint = () => {
    const bytes = [];
    do {
      bytes.push( buffer[cursor.offset++] );
    } while ( bytes.at( -1 ) >= 128 );
    return bytes.reduce( ( value, byte, index ) => value + ( ( byte % 128 ) * ( 128 ** index ) ), 0 );
  };
  const readBytes = length => {
    cursor.offset += length;
    return buffer.subarray( cursor.offset - length, cursor.offset );
  };
  const readValueByWireType = { 0: readVarint, 1: () => readBytes( 8 ), 2: () => readBytes( readVarint() ), 5: () => readBytes( 4 ) };

  while ( cursor.offset < buffer.length ) {
    const tag = readVarint();
    ( fields[Math.floor( tag / 8 )] ??= [] ).push( readValueByWireType[tag % 8]() );
  }
  return fields;
};

describe( 'otel/setup with the real OpenTelemetry and Temporal packages', () => {
  const state = { otel: null };

  beforeAll( async () => {
    server.listen( 0, '127.0.0.1' );
    await once( server, 'listening' );
    vi.stubEnv( 'OTEL_EXPORTER_OTLP_ENDPOINT', `http://127.0.0.1:${server.address().port}` );
    vi.stubEnv( 'OTEL_EXPORTER_OTLP_HEADERS', 'x-api-key=secret' );
    vi.stubEnv( 'OTEL_SERVICE_NAME', 'output-test' );
    state.otel = createOtelInterface();
  } );

  afterAll( () => {
    vi.unstubAllEnvs();
    server.closeAllConnections();
    server.close();
  } );

  it( 'registers the tracer provider where Temporal sees it, with no warnings', () => {
    expect( logMock.warn ).not.toHaveBeenCalled();
    expect( logMock.error ).not.toHaveBeenCalled();
  } );

  it( 'resolves Temporal\'s workflow interceptors module and builds the exporter sink', () => {
    expect( existsSync( state.otel.interceptors.workflow[0] ) ).toBe( true );
    expect( state.otel.sinks.exporter.export.fn ).toBeTypeOf( 'function' );
  } );

  it( 'exports activity spans as protobuf to the endpoint, with the headers and service name from the OTEL_* variables', async () => {
    const ctx = { info: { activityType: 'myStep', activityId: '1', inWorkflow: false } };
    const { inbound } = state.otel.interceptors.activity[0]( ctx );

    await expect( inbound.execute( { headers: {} }, async () => 'done' ) ).resolves.toBe( 'done' );
    await state.otel.flush( 5_000 );

    expect( logMock.warn ).not.toHaveBeenCalled();
    expect( requests ).toHaveLength( 1 );
    expect( requests[0] ).toMatchObject( {
      method: 'POST',
      url: '/v1/traces',
      headers: { 'content-type': 'application/x-protobuf', 'x-api-key': 'secret' }
    } );
    // Field numbers from OTLP's trace.proto: ExportTraceServiceRequest.resource_spans = 1; ResourceSpans.resource = 1, scope_spans = 2; Resource.attributes = 1; KeyValue.key = 1, value = 2; AnyValue.string_value = 1; ScopeSpans.spans = 2; Span.name = 5
    const [ resourceSpans ] = readProtobufFields( requests[0].body )[1].map( readProtobufFields );
    const attributes = readProtobufFields( resourceSpans[1][0] )[1].map( readProtobufFields ).map( keyValue => ( {
      key: keyValue[1][0].toString(),
      value: readProtobufFields( keyValue[2][0] )[1]?.[0]?.toString()
    } ) );
    const [ span ] = readProtobufFields( resourceSpans[2][0] )[2].map( readProtobufFields );
    expect( attributes ).toContainEqual( { key: 'service.name', value: 'output-test' } );
    expect( span[5][0].toString() ).toBe( 'RunActivity:myStep' );
  } );
} );

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { context, diag, DiagLogLevel, propagation, trace } from '@opentelemetry/api';
import { W3CTraceContextPropagator } from '@opentelemetry/core';
import { detectResources, envDetector } from '@opentelemetry/resources';
import { makeWorkflowExporter } from '@temporalio/interceptors-opentelemetry-v2';
import { setTimeout as delay } from 'node:timers/promises';
import { InstrumentationInterface } from './interface.js';
import { createOtelInterface } from './setup.js';

const { logMock, serializeErrorMock, forceFlushMock, created, temporalApi, createRequireMock } = vi.hoisted( () => {
  const created = {};
  const temporalApi = { delegate: undefined };
  return {
    logMock: { warn: vi.fn(), error: vi.fn() },
    serializeErrorMock: vi.fn( error => ( { name: error.name, message: error.message } ) ),
    forceFlushMock: vi.fn(),
    created,
    temporalApi,
    createRequireMock: vi.fn( () => () => ( {
      trace: { getTracerProvider: () => ( { getDelegate: () => temporalApi.delegate ?? created.provider } ) }
    } ) )
  };
} );

vi.mock( '#logger', () => ( { createChildLogger: () => logMock } ) );
vi.mock( '#helpers/error_serializer', () => ( { serializeError: serializeErrorMock } ) );
vi.mock( '@opentelemetry/api', () => ( {
  context: { setGlobalContextManager: vi.fn() },
  diag: { setLogger: vi.fn() },
  DiagLogLevel: { WARN: 50 },
  propagation: { setGlobalPropagator: vi.fn() },
  trace: { setGlobalTracerProvider: vi.fn() }
} ) );
vi.mock( '@opentelemetry/context-async-hooks', () => ( {
  AsyncLocalStorageContextManager: class {
    enable() {
      this.enabled = true;
      created.contextManager = this;
      return this;
    }
  }
} ) );
vi.mock( '@opentelemetry/core', () => ( { W3CTraceContextPropagator: class {} } ) );
vi.mock( '@opentelemetry/exporter-trace-otlp-proto', () => ( { OTLPTraceExporter: class {} } ) );
vi.mock( '@opentelemetry/resources', () => {
  const resource = { name: 'merged' };
  return {
    defaultResource: () => ( { merge: detected => ( { ...resource, detected } ) } ),
    detectResources: vi.fn( () => ( { name: 'detected' } ) ),
    envDetector: { name: 'envDetector' }
  };
} );
vi.mock( '@opentelemetry/sdk-trace-base', () => ( {
  BatchSpanProcessor: class {
    constructor( exporter ) {
      this.exporter = exporter;
      this.forceFlush = forceFlushMock;
      created.spanProcessor = this;
    }
  },
  BasicTracerProvider: class {
    constructor( config ) {
      this.config = config;
      created.provider = this;
    }
  }
} ) );
vi.mock( '@temporalio/interceptors-opentelemetry-v2', () => ( {
  makeWorkflowExporter: vi.fn( () => ( { name: 'exporterSink' } ) ),
  OpenTelemetryActivityInboundInterceptor: class {
    constructor( ctx ) {
      this.ctx = ctx;
    }
  },
  OpenTelemetryActivityOutboundInterceptor: class {
    constructor( ctx ) {
      this.ctx = ctx;
    }
  }
} ) );
vi.mock( 'node:timers/promises', () => ( { setTimeout: vi.fn() } ) );
vi.mock( 'node:module', () => ( { createRequire: createRequireMock } ) );

describe( 'createOtelInterface', () => {
  beforeEach( () => {
    vi.clearAllMocks();
    trace.setGlobalTracerProvider.mockReturnValue( true );
    temporalApi.delegate = undefined;
    forceFlushMock.mockResolvedValue( undefined );
    delay.mockReturnValue( new Promise( () => {} ) );
  } );

  it( 'forwards OpenTelemetry diagnostics from warn up to the worker logs, serializing errors', () => {
    createOtelInterface();

    expect( diag.setLogger ).toHaveBeenCalledWith( expect.any( Object ), DiagLogLevel.WARN );
    const [ logger ] = diag.setLogger.mock.calls[0];
    const error = new Error( 'export failed' );

    logger.warn( 'warn message', error, 'detail' );
    logger.error( 'error message', 'detail' );

    expect( serializeErrorMock ).toHaveBeenCalledWith( error );
    expect( logMock.warn ).toHaveBeenCalledWith( 'warn message', { args: [ { name: 'Error', message: 'export failed' }, 'detail' ] } );
    expect( logMock.error ).toHaveBeenCalledWith( 'error message', { args: [ 'detail' ] } );
  } );

  it( 'registers the tracer provider, context manager and propagator globally', () => {
    createOtelInterface();

    expect( detectResources ).toHaveBeenCalledWith( { detectors: [ envDetector ] } );
    expect( created.provider.config ).toEqual( {
      resource: { name: 'merged', detected: { name: 'detected' } },
      spanProcessors: [ created.spanProcessor ]
    } );
    expect( trace.setGlobalTracerProvider ).toHaveBeenCalledWith( created.provider );
    expect( created.contextManager.enabled ).toBe( true );
    expect( context.setGlobalContextManager ).toHaveBeenCalledWith( created.contextManager );
    expect( propagation.setGlobalPropagator ).toHaveBeenCalledWith( expect.any( W3CTraceContextPropagator ) );
    expect( logMock.warn ).not.toHaveBeenCalled();
  } );

  it( 'warns when another tracer provider was registered first', () => {
    trace.setGlobalTracerProvider.mockReturnValue( false );

    createOtelInterface();

    expect( logMock.warn ).toHaveBeenCalledWith(
      'Another tracer provider was registered first, activity spans go to it, workflow spans to the OTLP exporter'
    );
  } );

  it( 'reads the tracer provider through the @opentelemetry/api copy Temporal resolves', () => {
    createOtelInterface();

    expect( createRequireMock ).toHaveBeenCalledWith( expect.stringMatching( /interceptors-opentelemetry-v2\/lib\/index\.js$/ ) );
    expect( logMock.warn ).not.toHaveBeenCalled();
  } );

  it( 'warns when Temporal\'s @opentelemetry/api copy cannot see the tracer provider', () => {
    temporalApi.delegate = { name: 'noopProvider' };

    createOtelInterface();

    expect( logMock.warn ).toHaveBeenCalledOnce();
    expect( logMock.warn ).toHaveBeenCalledWith( expect.stringContaining( 'Temporal uses another @opentelemetry/api copy' ) );
  } );

  it( 'skips the copy check when another tracer provider was registered first', () => {
    trace.setGlobalTracerProvider.mockReturnValue( false );

    createOtelInterface();

    expect( createRequireMock ).not.toHaveBeenCalled();
    expect( logMock.warn ).toHaveBeenCalledOnce();
  } );

  it( 'returns the exporter sink built from the span processor and the resource', () => {
    const result = createOtelInterface();

    expect( result ).toBeInstanceOf( InstrumentationInterface );
    expect( makeWorkflowExporter ).toHaveBeenCalledWith( created.spanProcessor, created.provider.config.resource );
    expect( result.sinks ).toEqual( { exporter: { name: 'exporterSink' } } );
  } );

  it( 'returns an activity interceptor factory that creates the inbound and outbound interceptors', () => {
    const ctx = { info: {} };

    const { interceptors } = createOtelInterface();
    const [ factory ] = interceptors.activity;
    const { inbound, outbound } = factory( ctx );

    expect( interceptors.activity ).toHaveLength( 1 );
    expect( inbound.ctx ).toBe( ctx );
    expect( outbound.ctx ).toBe( ctx );
  } );

  it( 'returns the path of Temporal\'s workflow interceptors module', () => {
    const { interceptors } = createOtelInterface();

    expect( interceptors.workflow ).toEqual( [ expect.stringMatching( /interceptors-opentelemetry-v2\/lib\/workflow-interceptors\.js$/ ) ] );
  } );

  describe( 'flush', () => {
    it( 'flushes the span processor, with an unref\'d timer', async () => {
      const { flush } = createOtelInterface();

      await flush( 1000 );

      expect( forceFlushMock ).toHaveBeenCalledOnce();
      expect( delay ).toHaveBeenCalledWith( 1000, false, { ref: false } );
      expect( logMock.warn ).not.toHaveBeenCalled();
    } );

    it( 'warns when the timeout is reached first', async () => {
      forceFlushMock.mockReturnValue( new Promise( () => {} ) );
      delay.mockResolvedValue( false );
      const { flush } = createOtelInterface();

      await flush( 1000 );

      expect( logMock.warn ).toHaveBeenCalledWith( 'Flush timeout exceeded' );
    } );

    it( 'warns instead of throwing when the flush fails', async () => {
      const error = new Error( 'collector down' );
      forceFlushMock.mockRejectedValue( error );
      const { flush } = createOtelInterface();

      await expect( flush( 1000 ) ).resolves.toBeUndefined();

      expect( serializeErrorMock ).toHaveBeenCalledWith( error );
      expect( logMock.warn ).toHaveBeenCalledWith( 'Flush failed', { error: { name: 'Error', message: 'collector down' } } );
    } );
  } );
} );

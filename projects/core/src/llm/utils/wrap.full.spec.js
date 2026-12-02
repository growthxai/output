import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { generateText, Output, streamText, stepCountIs, tool, ToolLoopAgent } from 'ai';
import { MockLanguageModelV4, simulateReadableStream } from 'ai/test';
import { z } from 'zod';
import { addEventActionWithContext, EventAction } from '#tracing';
import { stepEventBus } from '#bus';
import { BusEventType } from '#consts';
import { wrapStream, wrapTextGeneration } from './wrap.js';

const mocks = vi.hoisted( () => ( {
  calculateCosts: vi.fn(),
  calculateLegacyCosts: vi.fn(),
  convertCostToLegacy: vi.fn()
} ) );

vi.mock( './cost.js', () => ( {
  calculateCosts: mocks.calculateCosts,
  calculateLegacyCosts: mocks.calculateLegacyCosts
} ) );

vi.mock( './legacy_cost_attribute.js', () => ( {
  convertCostToLegacy: mocks.convertCostToLegacy
} ) );

vi.mock( '#tracing', async importOriginal => ( {
  ...await importOriginal(),
  addEventActionWithContext: vi.fn()
} ) );

const prompt = {
  name: 'writer@v1',
  config: { provider: 'openai', model: 'gpt-test' }
};

/** Grounded prompt, so the web searches reported by the steps resolve to a per-query billing unit */
const groundedPrompt = {
  name: 'writer@v1',
  config: { provider: 'google-vertex', model: 'gemini-3-pro' }
};

const mockCost = { type: 'llm:generation:cost', total: 0.001, items: [] };

/** Provider metadata a grounded Vertex step carries */
const groundedMetadata = webSearchQueries => ( { vertex: { groundingMetadata: { webSearchQueries } } } );

/** Usage shape the language model protocol reports; the sdk flattens it before we see it */
const modelUsage = {
  inputTokens: { total: 10, noCache: 10 },
  outputTokens: { total: 5 },
  totalTokens: { total: 15 }
};

/** Finish reason the language model protocol reports; the sdk reads its unified value */
const finish = unified => ( { unified, raw: undefined } );

const textChunks = [
  { type: 'stream-start', warnings: [] },
  { type: 'text-start', id: '1' },
  { type: 'text-delta', id: '1', delta: 'hello' },
  { type: 'text-end', id: '1' }
];

/** Finishes a step with a tool call, so the loop reports usage and then runs the tool */
const toolCallChunks = [
  { type: 'stream-start', warnings: [] },
  { type: 'tool-input-start', id: 'call-1', toolName: 'stop' },
  { type: 'tool-input-delta', id: 'call-1', delta: '{}' },
  { type: 'tool-input-end', id: 'call-1' },
  { type: 'tool-call', toolCallId: 'call-1', toolName: 'stop', input: '{}' },
  { type: 'finish', finishReason: finish( 'tool-calls' ), usage: modelUsage }
];

const generatingModel = () => new MockLanguageModelV4( {
  doGenerate: async () => ( {
    content: [ { type: 'text', text: 'hello' } ],
    finishReason: finish( 'stop' ),
    usage: modelUsage,
    warnings: []
  } )
} );

const streamingModel = chunks => new MockLanguageModelV4( {
  doStream: async () => ( { stream: simulateReadableStream( { chunks } ) } )
} );

/** Resolves a lazy emit factory the bus would invoke when listeners exist */
const resolveEmitPayload = payload => ( typeof payload === 'function' ? payload() : payload );

/** Normalized usage carried by the metering event, or undefined when nothing was billed */
const billedUsage = () => resolveEmitPayload(
  stepEventBus.emit.mock.calls.find( ( [ name ] ) => name === BusEventType.LLM_METERING )?.[1]
)?.usage;

/** Payloads of the llm request events, in emit order */
const requestEvents = () => stepEventBus.emit.mock.calls
  .filter( ( [ name ] ) => name === BusEventType.LLM_REQUEST )
  .map( ( [ , payload ] ) => resolveEmitPayload( payload ) );

/** Reads the stream to the end the way a consumer does; error parts arrive through the sdk `onError` */
const consume = stream => stream.consumeStream();

/**
 * Exercises the wrappers against the real ai sdk with a mock model, so a change in which lifecycle
 * events the sdk emits - or in what they carry - fails here instead of going unnoticed by the unit
 * specs, which mock the sdk away.
 */
describe( 'wrap against the real ai sdk', () => {
  beforeEach( () => {
    vi.clearAllMocks();
    mocks.calculateCosts.mockReturnValue( mockCost );
    mocks.calculateLegacyCosts.mockReturnValue( mockCost );
    mocks.convertCostToLegacy.mockReturnValue( null );
    vi.spyOn( stepEventBus, 'emit' ).mockImplementation( () => {} );
  } );

  afterEach( () => {
    vi.restoreAllMocks();
  } );

  it( 'bills a completed generation from the returned response', async () => {
    const wrapped = await wrapTextGeneration( {
      name: 'generateText',
      prompt,
      fn: ( { onStepEndHook } ) => generateText( { model: generatingModel(), prompt: 'hi', onStepEnd: onStepEndHook } )
    } );

    expect( billedUsage() ).toMatchObject( { input: 10, output: 5, total: 15, status: 'complete' } );
    expect( wrapped.cost ).toBe( mockCost );
  } );

  it( 'bills a generation that throws after the model ran', async () => {
    await expect( wrapTextGeneration( {
      name: 'generateText',
      prompt,
      fn: async ( { onStepEndHook } ) => {
        await generateText( { model: generatingModel(), prompt: 'hi', onStepEnd: onStepEndHook } );
        throw new Error( 'output validation failed' );
      }
    } ) ).rejects.toThrow();

    expect( billedUsage() ).toMatchObject( { input: 10, output: 5, total: 15 } );
  } );

  // Grounding never reaches the aggregate usage, so it has to be read from the steps the response carries
  it( 'sums the tokens and the grounding of every step of a completed run', async () => {
    const state = { modelCalls: 0 };
    const model = new MockLanguageModelV4( {
      doGenerate: async () => {
        state.modelCalls += 1;
        // the first step searches and calls the tool, the second one answers
        const searching = state.modelCalls === 1;
        return {
          content: searching ?
            [ { type: 'tool-call', toolCallId: 'call-1', toolName: 'search', input: '{}' } ] :
            [ { type: 'text', text: 'hello' } ],
          finishReason: finish( searching ? 'tool-calls' : 'stop' ),
          usage: modelUsage,
          providerMetadata: groundedMetadata( [ 'a', 'b' ] ),
          warnings: []
        };
      }
    } );

    const wrapped = await wrapTextGeneration( {
      name: 'generateText',
      prompt: groundedPrompt,
      fn: ( { onStepEndHook } ) => generateText( {
        model,
        prompt: 'hi',
        maxRetries: 0,
        stopWhen: stepCountIs( 5 ),
        tools: { search: tool( { inputSchema: z.object( {} ), execute: async () => 'result' } ) },
        onStepEnd: onStepEndHook
      } )
    } );

    expect( billedUsage() ).toMatchObject( {
      input: 20,
      output: 10,
      total: 30,
      status: 'complete',
      items: expect.arrayContaining( [ { group: 'tools', label: 'grounding_query', amount: 4 } ] )
    } );
    expect( wrapped.cost ).toBe( mockCost );
  } );

  // Grounding is reported per step, so a run that never reaches `onEnd` has the step events as its only record
  it( 'sums the tokens and the grounding of every completed step when the run fails mid loop', async () => {
    const state = { modelCalls: 0 };
    const model = new MockLanguageModelV4( {
      doGenerate: async () => {
        state.modelCalls += 1;
        // two grounded steps finish, then the provider fails the third one
        if ( state.modelCalls > 2 ) {
          throw new Error( 'provider failed mid loop' );
        }
        return {
          content: [ { type: 'tool-call', toolCallId: `call-${state.modelCalls}`, toolName: 'search', input: '{}' } ],
          finishReason: finish( 'tool-calls' ),
          usage: modelUsage,
          providerMetadata: groundedMetadata( [ 'a', 'b' ] ),
          warnings: []
        };
      }
    } );

    await expect( wrapTextGeneration( {
      name: 'generateText',
      prompt: groundedPrompt,
      fn: ( { onStepEndHook } ) => generateText( {
        model,
        prompt: 'hi',
        maxRetries: 0,
        stopWhen: stepCountIs( 5 ),
        tools: { search: tool( { inputSchema: z.object( {} ), execute: async () => 'result' } ) },
        onStepEnd: onStepEndHook
      } )
    } ) ).rejects.toThrow();

    // per-step usage, summed: treating the aggregate as per-step would double-count
    expect( billedUsage() ).toMatchObject( {
      input: 20,
      output: 10,
      total: 30,
      items: expect.arrayContaining( [ { group: 'tools', label: 'grounding_query', amount: 4 } ] )
    } );
  } );

  // Agents merge the step callback with their own settings, so the hook must survive `prepareCall`
  it( 'bills an agent generation, so the step hook must survive prepareCall', async () => {
    const agent = new ToolLoopAgent( { model: generatingModel() } );

    const wrapped = await wrapTextGeneration( {
      name: 'Agent.generate',
      prompt,
      fn: ( { onStepEndHook } ) =>
        agent.generate( { messages: [ { role: 'user', content: 'hi' } ], onStepEnd: onStepEndHook } )
    } );

    expect( billedUsage() ).toMatchObject( { input: 10, output: 5, total: 15, status: 'complete' } );
    expect( wrapped.cost ).toBe( mockCost );
  } );

  it( 'bills a stream that reports an error before the usage it already spent', async () => {
    const chunks = [
      ...textChunks,
      { type: 'error', error: new Error( 'provider chunk failed' ) },
      { type: 'finish', finishReason: finish( 'error' ), usage: modelUsage }
    ];

    const stream = wrapStream( {
      name: 'streamText',
      prompt,
      fn: ( { onEndHook, onErrorHook, onStepEndHook, onAbortHook } ) => streamText( {
        model: streamingModel( chunks ),
        prompt: 'hi',
        onStepEnd: onStepEndHook,
        onAbort: onAbortHook,
        onEnd: response => onEndHook( response ),
        onError: event => onErrorHook( event )
      } )
    } );

    await consume( stream );

    await vi.waitFor( () => expect( billedUsage() ).toBeDefined() );
    expect( billedUsage() ).toMatchObject( { input: 10, output: 5, total: 15 } );
    expect( addEventActionWithContext ).toHaveBeenCalledWith( EventAction.ERROR, expect.anything() );
  } );

  it( 'bills a stream that ends normally', async () => {
    const chunks = [ ...textChunks, { type: 'finish', finishReason: finish( 'stop' ), usage: modelUsage } ];

    const stream = wrapStream( {
      name: 'streamText',
      prompt,
      fn: ( { onEndHook, onErrorHook, onStepEndHook, onAbortHook } ) => streamText( {
        model: streamingModel( chunks ),
        prompt: 'hi',
        onStepEnd: onStepEndHook,
        onAbort: onAbortHook,
        onEnd: response => onEndHook( response ),
        onError: event => onErrorHook( event )
      } )
    } );

    await consume( stream );

    await vi.waitFor( () => expect( billedUsage() ).toBeDefined() );
    expect( billedUsage() ).toMatchObject( { input: 10, output: 5, total: 15, status: 'complete' } );
    expect( addEventActionWithContext ).not.toHaveBeenCalledWith( EventAction.ERROR, expect.anything() );
  } );

  it( 'bills the finished steps before the consumer sees an abort', async () => {
    const abortController = new AbortController();
    const state = { modelCalls: 0, billedAtAbort: undefined };
    const model = new MockLanguageModelV4( {
      doStream: async () => {
        state.modelCalls += 1;
        // cancel the run once the first step reported its usage, while the second one is starting
        if ( state.modelCalls > 1 ) {
          abortController.abort( new DOMException( 'Cancelled by caller', 'AbortError' ) );
        }
        const chunks = state.modelCalls === 1 ?
          toolCallChunks :
          [ ...textChunks, { type: 'finish', finishReason: finish( 'stop' ), usage: modelUsage } ];
        return { stream: simulateReadableStream( { chunks } ) };
      }
    } );

    const stream = wrapStream( {
      name: 'streamText',
      prompt,
      abortSignal: abortController.signal,
      fn: ( { onEndHook, onErrorHook, onStepEndHook, onAbortHook } ) => streamText( {
        model,
        prompt: 'hi',
        abortSignal: abortController.signal,
        stopWhen: stepCountIs( 3 ),
        tools: { stop: tool( { inputSchema: z.object( {} ), execute: async () => 'stopped' } ) },
        onStepEnd: onStepEndHook,
        onAbort: onAbortHook,
        onEnd: response => onEndHook( response ),
        onError: event => onErrorHook( event )
      } )
    } );

    for await ( const part of stream.stream ) {
      if ( part.type === 'abort' ) {
        state.billedAtAbort = billedUsage();
      }
    }

    // the sdk awaits its abort event, so the spent tokens are billed before the cancellation lands
    expect( state.billedAtAbort ).toMatchObject( { input: 10, output: 5, total: 15 } );
  } );

  describe( 'llm request event', () => {
    it( 'emits a completed generation with its steps and without a plain text output', async () => {
      await wrapTextGeneration( {
        name: 'generateText',
        prompt,
        fn: ( { onStepEndHook } ) => generateText( { model: generatingModel(), prompt: 'hi', onStepEnd: onStepEndHook } )
      } );

      const [ event, ...others ] = requestEvents();
      expect( others ).toEqual( [] );
      expect( event ).toMatchObject( {
        callId: expect.stringMatching( /^generateText-/ ),
        operation: 'generateText',
        prompt,
        outcome: 'success',
        attributes: { cost: mockCost, usage: expect.objectContaining( { input: 10, output: 5 } ) }
      } );
      expect( event.response.steps ).toEqual( [
        expect.objectContaining( { content: [ expect.objectContaining( { type: 'text', text: 'hello' } ) ], finishReason: 'stop' } )
      ] );
      expect( event.response ).not.toHaveProperty( 'output' );
    } );

    it( 'shares the call id with the metering event', async () => {
      await wrapTextGeneration( {
        name: 'generateText',
        prompt,
        fn: ( { onStepEndHook } ) => generateText( { model: generatingModel(), prompt: 'hi', onStepEnd: onStepEndHook } )
      } );

      const metering = resolveEmitPayload(
        stepEventBus.emit.mock.calls.find( ( [ name ] ) => name === BusEventType.LLM_METERING )[1]
      );
      expect( metering.callId ).toBe( requestEvents()[0].callId );
    } );

    it( 'adds the parsed output of a structured generation', async () => {
      const model = new MockLanguageModelV4( {
        doGenerate: async () => ( {
          content: [ { type: 'text', text: '{"answer":"ok"}' } ],
          finishReason: finish( 'stop' ),
          usage: modelUsage,
          warnings: []
        } )
      } );

      await wrapTextGeneration( {
        name: 'generateText',
        prompt,
        fn: ( { onStepEndHook } ) => generateText( {
          model,
          prompt: 'hi',
          output: Output.object( { schema: z.object( { answer: z.string() } ) } ),
          onStepEnd: onStepEndHook
        } )
      } );

      expect( requestEvents()[0].response.output ).toEqual( { answer: 'ok' } );
    } );

    it( 'emits a stream that ends normally once', async () => {
      const chunks = [ ...textChunks, { type: 'finish', finishReason: finish( 'stop' ), usage: modelUsage } ];

      const stream = wrapStream( {
        name: 'streamText',
        prompt,
        fn: ( { onEndHook, onErrorHook, onStepEndHook, onAbortHook } ) => streamText( {
          model: streamingModel( chunks ),
          prompt: 'hi',
          onStepEnd: onStepEndHook,
          onAbort: onAbortHook,
          onEnd: response => onEndHook( response ),
          onError: event => onErrorHook( event )
        } )
      } );

      await consume( stream );

      await vi.waitFor( () => expect( requestEvents() ).toHaveLength( 1 ) );
      expect( requestEvents()[0] ).toMatchObject( { operation: 'streamText', outcome: 'success' } );
      expect( requestEvents()[0].response.steps[0].content ).toEqual( [ expect.objectContaining( { type: 'text', text: 'hello' } ) ] );
    } );

    it( 'emits a stream that errors once, even when it also ends', async () => {
      const chunks = [
        ...textChunks,
        { type: 'error', error: new Error( 'provider chunk failed' ) },
        { type: 'finish', finishReason: finish( 'error' ), usage: modelUsage }
      ];

      const stream = wrapStream( {
        name: 'streamText',
        prompt,
        fn: ( { onEndHook, onErrorHook, onStepEndHook, onAbortHook } ) => streamText( {
          model: streamingModel( chunks ),
          prompt: 'hi',
          onStepEnd: onStepEndHook,
          onAbort: onAbortHook,
          onEnd: response => onEndHook( response ),
          onError: event => onErrorHook( event )
        } )
      } );

      await consume( stream );
      await vi.waitFor( () => expect( billedUsage() ).toBeDefined() );

      expect( requestEvents() ).toHaveLength( 1 );
      expect( requestEvents()[0] ).toMatchObject( {
        outcome: 'error',
        error: expect.objectContaining( { message: 'provider chunk failed' } )
      } );
    } );
  } );
} );

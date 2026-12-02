import { describe, it, expect, vi, beforeEach } from 'vitest';
import { generateImage, generateText, Output, simulateReadableStream, stepCountIs, streamText, tool } from 'ai';
import { MockImageModelV4, MockLanguageModelV4 } from 'ai/test';
import { z } from 'zod';

const mocks = vi.hoisted( () => ( {
  logger: { error: vi.fn() }
} ) );

vi.mock( '#runtime_logger', () => ( {
  Logger: mocks.logger
} ) );

import { serializeImageResponse, serializeResponse, serializeTextResponse } from './response_serializer.js';

/** PNG signature (8 bytes) encoded as base64, so the sdk detects the media type */
const pngBase64 = 'iVBORw0KGgo=';

const timestamp = new Date( '2026-01-01T00:00:00.000Z' );

/** Usage shape the language model protocol reports; the sdk flattens it before we see it */
const modelUsage = {
  inputTokens: { total: 10, noCache: 10 },
  outputTokens: { total: 5 },
  totalTokens: { total: 15 }
};

/** Finish reason the language model protocol reports; the sdk reads its unified value */
const finish = unified => ( { unified, raw: undefined } );

/** Language model result carrying everything the serializer has to drop: the request body, the response headers and body */
const modelResult = ( content, { finishReason = 'stop' } = {} ) => ( {
  content,
  finishReason: finish( finishReason ),
  usage: modelUsage,
  warnings: [],
  providerMetadata: { openai: { responseId: 'resp-1' } },
  request: { body: { secret: 'request-body' } },
  response: { id: 'resp-1', timestamp, modelId: 'gpt-test', headers: { 'x-secret': 'header' }, body: { secret: 'response-body' } }
} );

/** Model that answers each call with the next result of the list */
const createModel = ( ...results ) => {
  const state = { calls: 0 };
  return new MockLanguageModelV4( {
    provider: 'openai',
    modelId: 'gpt-test',
    doGenerate: async () => results[Math.min( state.calls++, results.length - 1 )]
  } );
};

const generate = ( model, options = {} ) => generateText( { model, prompt: 'hi', maxRetries: 0, ...options } );

/** Returns the event the sdk hands to `onEnd` after the stream is consumed */
const streamToEnd = async ( chunks, options = {} ) => {
  const state = {};
  const model = new MockLanguageModelV4( { doStream: async () => ( { stream: simulateReadableStream( { chunks } ) } ) } );
  const onEnd = event => {
    state.event = event;
  };
  const stream = streamText( { model, prompt: 'hi', ...options, onEnd } );
  await stream.consumeStream();
  return state.event;
};

const textChunks = text => [
  { type: 'stream-start', warnings: [] },
  { type: 'text-start', id: '1' },
  { type: 'text-delta', id: '1', delta: text },
  { type: 'text-end', id: '1' },
  { type: 'finish', finishReason: finish( 'stop' ), usage: modelUsage }
];

const searchTool = tool( { inputSchema: z.object( { q: z.string() } ), execute: async () => 'found' } );
const searchCall = { type: 'tool-call', toolCallId: 'call-1', toolName: 'search', input: '{"q":"x"}' };

describe( 'serializeTextResponse', () => {
  beforeEach( () => {
    vi.clearAllMocks();
  } );

  it( 'keeps only the debug fields of each step', async () => {
    const response = await generate( createModel( modelResult( [ { type: 'text', text: 'hello' } ] ) ) );

    expect( serializeTextResponse( response ) ).toEqual( {
      steps: [ {
        stepNumber: 0,
        model: { provider: 'openai', modelId: 'gpt-test' },
        content: [ { type: 'text', text: 'hello' } ],
        finishReason: 'stop',
        usage: expect.objectContaining( { inputTokens: 10, outputTokens: 5, totalTokens: 15 } ),
        warnings: [],
        providerMetadata: { openai: { responseId: 'resp-1' } },
        response: { id: 'resp-1', timestamp: timestamp.toISOString() }
      } ]
    } );
  } );

  it( 'drops the request, the response headers, body and messages and the contexts', async () => {
    const response = await generate( createModel( modelResult( [ { type: 'text', text: 'hello' } ] ) ), { runtimeContext: { user: 'u-1' } } );

    const serialized = JSON.stringify( serializeTextResponse( response ) );

    for ( const dropped of [ 'request-body', 'response-body', 'x-secret', 'u-1', 'messages' ] ) {
      expect( serialized ).not.toContain( dropped );
    }
  } );

  it( 'keeps every step of a multi step call, tool parts included', async () => {
    const model = createModel( modelResult( [ searchCall ], { finishReason: 'tool-calls' } ), modelResult( [ { type: 'text', text: 'hello' } ] ) );

    const response = await generate( model, { tools: { search: searchTool }, stopWhen: stepCountIs( 5 ) } );
    const { steps } = serializeTextResponse( response );

    expect( steps.map( step => step.stepNumber ) ).toEqual( [ 0, 1 ] );
    expect( steps[0].content ).toEqual( [
      expect.objectContaining( { type: 'tool-call', toolCallId: 'call-1', toolName: 'search', input: { q: 'x' } } ),
      expect.objectContaining( { type: 'tool-result', toolCallId: 'call-1', toolName: 'search', output: 'found' } )
    ] );
    expect( steps[1].content ).toEqual( [ { type: 'text', text: 'hello' } ] );
  } );

  it.each( [ 'file', 'reasoning-file' ] )( 'replaces the data of a %s part with its size and media type', async type => {
    const file = { type, mediaType: 'image/png', data: { type: 'data', data: pngBase64 } };

    const response = await generate( createModel( modelResult( [ file, { type: 'text', text: 'here it is' } ] ) ) );
    const { steps: [ step ] } = serializeTextResponse( response );

    expect( step.content ).toEqual( [ { type, file: { size: 8, mediaType: 'image/png' } }, { type: 'text', text: 'here it is' } ] );
  } );

  it( 'omits the output when it is the text of the last step', async () => {
    const response = await generate( createModel( modelResult( [ { type: 'text', text: 'hello' } ] ) ) );

    expect( response.output ).toBe( 'hello' );
    expect( serializeTextResponse( response ) ).not.toHaveProperty( 'output' );
  } );

  it( 'omits the output when the response has none', async () => {
    const response = await generate( createModel( modelResult( [ searchCall ], { finishReason: 'tool-calls' } ) ), {
      tools: { search: searchTool },
      stopWhen: stepCountIs( 1 )
    } );

    expect( () => response.output ).toThrow();
    expect( serializeTextResponse( response ) ).not.toHaveProperty( 'output' );
  } );

  it( 'adds the output of a structured response', async () => {
    const response = await generate( createModel( modelResult( [ { type: 'text', text: '{"answer":"ok"}' } ] ) ), {
      output: Output.object( { schema: z.object( { answer: z.string() } ) } )
    } );

    expect( serializeTextResponse( response ).output ).toEqual( { answer: 'ok' } );
  } );

  it( 'adds the output of a structured response that is a string', async () => {
    const response = await generate( createModel( modelResult( [ { type: 'text', text: '{"result":"red"}' } ] ) ), {
      output: Output.choice( { options: [ 'red', 'blue' ] } )
    } );

    expect( serializeTextResponse( response ).output ).toBe( 'red' );
  } );

  it( 'serializes the stream end event', async () => {
    const event = await streamToEnd( textChunks( 'hello' ) );

    expect( serializeTextResponse( event ) ).toEqual( {
      steps: [ expect.objectContaining( { stepNumber: 0, content: [ { type: 'text', text: 'hello' } ], finishReason: 'stop' } ) ]
    } );
  } );

  it( 'adds the output of a structured stream end event', async () => {
    const event = await streamToEnd( textChunks( '{"answer":"ok"}' ), { output: Output.object( { schema: z.object( { answer: z.string() } ) } ) } );

    expect( serializeTextResponse( event ).output ).toEqual( { answer: 'ok' } );
  } );

  it( 'returns a copy that shares nothing with the response', async () => {
    const response = await generate( createModel( modelResult( [ { type: 'text', text: 'hello' } ] ) ) );

    const serialized = serializeTextResponse( response );
    serialized.steps[0].content[0].text = 'changed';
    serialized.steps[0].providerMetadata.openai.responseId = 'changed';

    expect( response.steps[0].content[0].text ).toBe( 'hello' );
    expect( response.steps[0].providerMetadata.openai.responseId ).toBe( 'resp-1' );
  } );

  it( 'returns no steps when the response has none', () => {
    expect( serializeTextResponse( null ) ).toEqual( { steps: [] } );
  } );

  it( 'returns null and logs when serialization fails', () => {
    expect( serializeTextResponse( { steps: 'not-an-array' } ) ).toBeNull();
    expect( mocks.logger.error ).toHaveBeenCalledWith( 'Text response serialization failed', { namespace: 'LLM', error: expect.any( String ) } );
  } );
} );

describe( 'serializeImageResponse', () => {
  beforeEach( () => {
    vi.clearAllMocks();
  } );

  const imageModel = () => new MockImageModelV4( {
    provider: 'openai',
    modelId: 'gpt-image-test',
    doGenerate: async () => ( {
      images: [ pngBase64 ],
      warnings: [],
      providerMetadata: { openai: { images: [ { revisedPrompt: 'a cat' } ] } },
      response: { timestamp, modelId: 'gpt-image-test', headers: { 'x-secret': 'header' } },
      usage: { inputTokens: 3, outputTokens: 0, totalTokens: 3 }
    } )
  } );

  it( 'replaces the images with their size and media type and keeps the call metadata', async () => {
    const response = await generateImage( { model: imageModel(), prompt: 'a cat', maxRetries: 0 } );

    expect( serializeImageResponse( response ) ).toEqual( {
      images: [ { size: 8, mediaType: 'image/png' } ],
      usage: { inputTokens: 3, outputTokens: 0, totalTokens: 3 },
      warnings: [],
      providerMetadata: { openai: { images: [ { revisedPrompt: 'a cat' } ] } },
      responses: [ { modelId: 'gpt-image-test', timestamp: timestamp.toISOString() } ]
    } );
  } );

  it( 'returns empty lists when the response has no images or responses', () => {
    expect( serializeImageResponse( {} ) ).toEqual( { images: [], responses: [] } );
  } );

  it( 'returns null and logs when serialization fails', () => {
    expect( serializeImageResponse( { responses: 'not-an-array' } ) ).toBeNull();
    expect( mocks.logger.error ).toHaveBeenCalledWith( 'Image response serialization failed', { namespace: 'LLM', error: expect.any( String ) } );
  } );
} );

describe( 'serializeResponse', () => {
  it( 'routes image responses by the images array', async () => {
    const response = await generateImage( {
      model: new MockImageModelV4( {
        doGenerate: async () => ( {
          images: [ pngBase64 ],
          warnings: [],
          response: { timestamp, modelId: 'gpt-image-test' },
          usage: { inputTokens: 3, outputTokens: 0, totalTokens: 3 }
        } )
      } ),
      prompt: 'a cat',
      maxRetries: 0
    } );

    expect( serializeResponse( response ) ).toEqual( serializeImageResponse( response ) );
  } );

  it( 'routes text responses when there is no images array', async () => {
    const response = await generate( createModel( modelResult( [ { type: 'text', text: 'hello' } ] ) ) );

    expect( serializeResponse( response ) ).toEqual( serializeTextResponse( response ) );
  } );

  it( 'routes to the text serializer when images is missing or not an array', () => {
    expect( serializeResponse( { steps: [] } ) ).toEqual( { steps: [] } );
    expect( serializeResponse( { images: null, steps: [] } ) ).toEqual( { steps: [] } );
    expect( serializeResponse( { images: 'TWFu', steps: [] } ) ).toEqual( { steps: [] } );
  } );

  it( 'routes an empty images array to the image serializer', () => {
    expect( serializeResponse( { images: [] } ) ).toEqual( serializeImageResponse( { images: [] } ) );
  } );
} );

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { NoObjectGeneratedError, Output } from 'ai';
import { MockLanguageModelV4, simulateReadableStream } from 'ai/test';
import { z } from 'zod';
import { FatalError } from '#errors';
import { stepEventBus } from '#bus';
import { BusEventType } from '#consts';
import { Agent } from '../agent.js';
import { generateText, generateTextWithStreaming } from '../generate.js';
import { registerProvider } from '../ai_provider.js';

vi.mock( './cost.js', () => ( {
  calculateCosts: () => null,
  calculateLegacyCosts: () => null
} ) );

vi.mock( './legacy_cost_attribute.js', () => ( { convertCostToLegacy: () => null } ) );

const answer = '{"title":"ok"}';
const usage = { inputTokens: { total: 10 }, outputTokens: { total: 5 } };

/** Registers a model that answers with a closed, schema valid object and the given finish reason */
const answerWith = unified => {
  const finishReason = { unified, raw: undefined };
  const model = new MockLanguageModelV4( {
    doGenerate: async () => ( { content: [ { type: 'text', text: answer } ], finishReason, usage, warnings: [] } ),
    doStream: async () => ( {
      stream: simulateReadableStream( {
        chunks: [
          { type: 'stream-start', warnings: [] },
          { type: 'text-start', id: '1' },
          { type: 'text-delta', id: '1', delta: answer },
          { type: 'text-end', id: '1' },
          { type: 'finish', finishReason, usage }
        ]
      } )
    } )
  } );
  registerProvider( 'mock', () => model );
};

const prompt = { name: 'writer@v1', fileDir: '.', config: { provider: 'mock', model: 'test' }, messages: [ { role: 'user', content: 'hi' } ] };
const structured = () => Output.object( { schema: z.object( { title: z.string() } ) } );

const calls = {
  generateText: ( { output } ) => generateText( { prompt, output } ),
  generateTextWithStreaming: ( { output } ) => generateTextWithStreaming( { prompt, output } ),
  'Agent.generate': ( { output, messageStore } ) => new Agent( { prompt, output, messageStore } ).generate(),
  'Agent.generateWithStreaming': ( { output, messageStore } ) => new Agent( { prompt, output, messageStore } ).generateWithStreaming()
};

const createStore = () => ( { getMessages: () => [], addMessages: vi.fn() } );

const billedUsage = () => {
  const payload = stepEventBus.emit.mock.calls.find( ( [ name ] ) => name === BusEventType.LLM_METERING )?.[1];
  return ( typeof payload === 'function' ? payload() : payload )?.usage;
};

describe.each( Object.entries( calls ) )( '%s at the output limit', ( _, call ) => {
  beforeEach( () => {
    vi.spyOn( stepEventBus, 'emit' ).mockImplementation( () => {} );
  } );

  afterEach( () => {
    vi.restoreAllMocks();
  } );

  it( 'rejects a structured output with a retryable error and bills its usage', async () => {
    answerWith( 'length' );

    const error = await call( { output: structured() } ).catch( e => e );

    expect( NoObjectGeneratedError.isInstance( error ) ).toBe( true );
    expect( error ).not.toBeInstanceOf( FatalError );
    expect( error ).toMatchObject( { finishReason: 'length', text: answer, message: expect.stringContaining( 'output limit' ) } );
    expect( billedUsage() ).toMatchObject( { input: 10, output: 5 } );
  } );

  it( 'returns the same structured output when it ends at stop', async () => {
    answerWith( 'stop' );

    await expect( call( { output: structured() } ) ).resolves.toMatchObject( { output: { title: 'ok' } } );
  } );

  it( 'returns plain text, with or without Output.text()', async () => {
    answerWith( 'length' );

    await expect( call( {} ) ).resolves.toMatchObject( { text: answer, finishReason: 'length' } );
    await expect( call( { output: Output.text() } ) ).resolves.toMatchObject( { text: answer, finishReason: 'length' } );
  } );
} );

describe.each( [ 'Agent.generate', 'Agent.generateWithStreaming' ] )( '%s message store', name => {
  it( 'stores nothing for a rejected answer', async () => {
    answerWith( 'length' );
    const messageStore = createStore();

    await expect( calls[name]( { output: structured(), messageStore } ) ).rejects.toThrow( 'output limit' );

    expect( messageStore.addMessages ).not.toHaveBeenCalled();
  } );
} );

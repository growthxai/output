import { describe, it, expect, vi, beforeEach } from 'vitest';

const mocks = vi.hoisted( () => ( {
  parseLLMUsage: vi.fn(),
  calculateCosts: vi.fn(),
  calculateLegacyCosts: vi.fn(),
  calculateProviderCosts: vi.fn(),
  getStepCostExtractorForProvider: vi.fn(),
  convertCostToLegacy: vi.fn(),
  logger: { error: vi.fn() }
} ) );

vi.mock( '#runtime_logger', () => ( {
  Logger: mocks.logger
} ) );

vi.mock( './usage.js', () => ( {
  parseLLMUsage: mocks.parseLLMUsage
} ) );

vi.mock( './cost.js', () => ( {
  calculateCosts: mocks.calculateCosts,
  calculateLegacyCosts: mocks.calculateLegacyCosts
} ) );

vi.mock( './provider_cost.js', () => ( {
  calculateProviderCosts: mocks.calculateProviderCosts
} ) );

vi.mock( '../ai_provider.js', () => ( {
  getStepCostExtractorForProvider: mocks.getStepCostExtractorForProvider
} ) );

vi.mock( './legacy_cost_attribute.js', () => ( {
  convertCostToLegacy: mocks.convertCostToLegacy
} ) );

vi.mock( '#tracing', async importOriginal => ( {
  ...await importOriginal(),
  addEventActionWithContext: vi.fn()
} ) );

vi.mock( '#bus', () => ( {
  stepEventBus: { emit: vi.fn() }
} ) );

import { addEventActionWithContext, EventAction } from '#tracing';
import { stepEventBus } from '#bus';
import { BusEventType } from '#consts';
import { Metering } from './metering.js';

const traceId = 'generateText-9000000000-a1b2c3d4';

const prompt = {
  name: 'writer@v1',
  config: { provider: 'openai', model: 'test-model' }
};

const mockUsage = {
  type: 'llm:generation:usage',
  providerId: 'openai',
  modelId: 'test-model',
  status: 'complete',
  input: 2,
  output: 1,
  total: 3,
  items: []
};

const mockCost = { type: 'llm:generation:cost', total: 0.001, items: [] };
const mockProviderCost = { type: 'llm:generation:cost', total: 0.42, items: [], pricingSource: 'provider' };
const mockLegacyPricingCost = { type: 'llm:generation:cost', total: 0.0005, items: [] };
const mockLegacyCost = { type: 'llm:usage', modelId: 'test-model', usage: [], total: 0.001, tokensUsed: 0 };

const step = tokens => ( { usage: { inputTokens: tokens, outputTokens: tokens } } );

const stepWithHeaders = ( tokens, headers ) => ( { ...step( tokens ), response: { headers } } );
const requestDetailsOf = ( ids, count ) => ( { ids, count, duration: expect.any( Number ) } );

const attributesOf = calls => calls.map( ( [ , { details } ] ) => details );
const eventNames = calls => calls.map( ( [ name ] ) => name );

describe( 'Metering', () => {
  beforeEach( () => {
    vi.clearAllMocks();
    mocks.parseLLMUsage.mockReturnValue( mockUsage );
    mocks.calculateCosts.mockReturnValue( mockCost );
    mocks.calculateLegacyCosts.mockReturnValue( mockLegacyPricingCost );
    mocks.calculateProviderCosts.mockReturnValue( mockProviderCost );
    mocks.getStepCostExtractorForProvider.mockReturnValue( null );
    mocks.convertCostToLegacy.mockReturnValue( mockLegacyCost );
  } );

  it( 'bills the response usage and steps', () => {
    const response = { usage: { inputTokens: 2, outputTokens: 1 }, steps: [ step( 2 ) ] };
    const metering = new Metering( { traceId, prompt } );

    metering.bill( response );

    expect( mocks.parseLLMUsage ).toHaveBeenCalledWith( {
      prompt,
      usage: response.usage,
      steps: response.steps,
      toolIdsByName: undefined,
      requestDetails: requestDetailsOf( [], 1 )
    } );
    expect( mocks.calculateCosts ).toHaveBeenCalledWith( mockUsage, [ mockUsage ] );
    expect( mocks.calculateLegacyCosts ).toHaveBeenCalledWith( mockUsage );
    expect( mocks.convertCostToLegacy ).toHaveBeenCalledWith( mockLegacyPricingCost );
    expect( metering.attributes ).toEqual( { usage: mockUsage, cost: mockCost, legacy: mockLegacyCost } );
  } );

  it( 'costs multi-step calls with usage parsed per request', () => {
    const firstStep = step( 2 );
    const secondStep = step( 3 );
    const firstUsage = { ...mockUsage, input: 2 };
    const secondUsage = { ...mockUsage, input: 3 };
    mocks.parseLLMUsage
      .mockReturnValueOnce( mockUsage )
      .mockReturnValueOnce( firstUsage )
      .mockReturnValueOnce( secondUsage );
    const metering = new Metering( { traceId, prompt } );

    metering.bill( {
      usage: { inputTokens: 5, outputTokens: 5 },
      steps: [ firstStep, secondStep ]
    } );

    expect( mocks.parseLLMUsage ).toHaveBeenNthCalledWith( 2, {
      prompt,
      usage: firstStep.usage,
      steps: [ firstStep ],
      toolIdsByName: undefined
    } );
    expect( mocks.parseLLMUsage ).toHaveBeenNthCalledWith( 3, {
      prompt,
      usage: secondStep.usage,
      steps: [ secondStep ],
      toolIdsByName: undefined
    } );
    expect( mocks.calculateCosts ).toHaveBeenCalledWith( mockUsage, [ firstUsage, secondUsage ] );
  } );

  it( 'passes unparsed step usage to costing', () => {
    mocks.parseLLMUsage
      .mockReturnValueOnce( mockUsage )
      .mockReturnValueOnce( mockUsage )
      .mockReturnValueOnce( null );
    const metering = new Metering( { traceId, prompt } );

    metering.bill( {
      usage: { inputTokens: 5, outputTokens: 5 },
      steps: [ step( 2 ), step( 3 ) ]
    } );

    expect( mocks.calculateCosts ).toHaveBeenCalledWith( mockUsage, [ mockUsage, null ] );
  } );

  it( 'passes provider tool ids to usage parsing', () => {
    const toolIdsByName = { research: 'openai.web_search' };
    const response = { usage: { inputTokens: 2, outputTokens: 1 }, steps: [ step( 2 ) ] };
    const metering = new Metering( { traceId, prompt, toolIdsByName } );

    metering.bill( response );

    expect( mocks.parseLLMUsage ).toHaveBeenCalledWith( {
      prompt,
      usage: response.usage,
      steps: response.steps,
      toolIdsByName,
      requestDetails: requestDetailsOf( [], 1 )
    } );
  } );

  it( 'prefers the response steps over the recorded ones', () => {
    const responseSteps = [ step( 10 ), step( 20 ) ];
    const metering = new Metering( { traceId, prompt } );

    metering.recordStep( step( 1 ) );
    metering.bill( { usage: { inputTokens: 30 }, steps: responseSteps } );

    expect( mocks.parseLLMUsage ).toHaveBeenCalledWith( expect.objectContaining( { steps: responseSteps } ) );
  } );

  it( 'falls back to the recorded steps when the response reports none', () => {
    const recorded = [ step( 5 ), step( 7 ) ];
    const metering = new Metering( { traceId, prompt } );

    recorded.forEach( metering.recordStep );
    metering.bill( { usage: { inputTokens: 12 }, steps: [] } );

    expect( mocks.parseLLMUsage ).toHaveBeenCalledWith( expect.objectContaining( { steps: recorded } ) );
  } );

  it( 'bills the collected steps when billed without a response', () => {
    const metering = new Metering( { traceId, prompt } );

    metering.recordStep( step( 5 ) );
    metering.bill();

    expect( mocks.parseLLMUsage ).toHaveBeenCalledWith( {
      prompt,
      usage: undefined,
      steps: [ step( 5 ) ],
      toolIdsByName: undefined,
      requestDetails: requestDetailsOf( [], 1 )
    } );
  } );

  describe( 'request details', () => {
    const requestDetailsPassed = () => mocks.parseLLMUsage.mock.calls[0][0].requestDetails;

    it( 'reads one request id per step from the response headers, in step order', () => {
      const metering = new Metering( { traceId, prompt } );

      metering.bill( {
        usage: { inputTokens: 5 },
        steps: [ stepWithHeaders( 2, { 'request-id': 'req-1' } ), stepWithHeaders( 3, { 'x-request-id': 'req-2' } ) ]
      } );

      expect( requestDetailsPassed() ).toEqual( requestDetailsOf( [ 'req-1', 'req-2' ], 2 ) );
    } );

    it( 'prefers request-id over x-request-id', () => {
      const metering = new Metering( { traceId, prompt } );

      metering.bill( {
        usage: { inputTokens: 2 },
        steps: [ stepWithHeaders( 2, { 'request-id': 'req-1', 'x-request-id': 'req-x' } ) ]
      } );

      expect( requestDetailsPassed().ids ).toEqual( [ 'req-1' ] );
    } );

    it( 'counts steps without headers and generates no id for them', () => {
      const metering = new Metering( { traceId, prompt } );

      metering.bill( {
        usage: { inputTokens: 7 },
        steps: [ stepWithHeaders( 2, { 'request-id': 'req-1' } ), step( 3 ), stepWithHeaders( 2, {} ) ]
      } );

      expect( requestDetailsPassed() ).toEqual( requestDetailsOf( [ 'req-1' ], 3 ) );
    } );

    it( 'reads the ids of the recorded steps when billed without a response', () => {
      const metering = new Metering( { traceId, prompt } );

      metering.recordStep( stepWithHeaders( 2, { 'request-id': 'req-1' } ) );
      metering.recordStep( stepWithHeaders( 3, { 'request-id': 'req-2' } ) );
      metering.bill();

      expect( requestDetailsPassed() ).toEqual( requestDetailsOf( [ 'req-1', 'req-2' ], 2 ) );
    } );

    it( 'reads the ids of image responses, which have no steps', () => {
      const metering = new Metering( { traceId, prompt } );

      metering.bill( { usage: { inputTokens: 2 }, responses: [ { headers: { 'x-request-id': 'req-img' } } ] } );

      expect( requestDetailsPassed() ).toEqual( requestDetailsOf( [ 'req-img' ], 1 ) );
    } );

    it( 'reports no requests for a response with neither steps nor responses', () => {
      const metering = new Metering( { traceId, prompt } );

      metering.bill( { usage: { inputTokens: 2 } } );

      expect( requestDetailsPassed() ).toEqual( requestDetailsOf( [], 0 ) );
    } );

    it( 'measures the duration from construction until billing starts', () => {
      const now = vi.spyOn( performance, 'now' );
      now.mockReturnValueOnce( 1000 ).mockReturnValueOnce( 1250 );
      const metering = new Metering( { traceId, prompt } );

      metering.bill( { usage: { inputTokens: 2 }, steps: [] } );
      now.mockRestore();

      expect( requestDetailsPassed().duration ).toBe( 250 );
    } );

    it.each( [
      [ 'rounds up, not to the nearest', 1000, 1250.4, 251 ],
      [ 'never reports zero for a call that took time', 1000, 1000.0001, 1 ],
      [ 'keeps a whole number of milliseconds as is', 1000, 1250, 250 ]
    ] )( '%s', ( _, start, end, expected ) => {
      const now = vi.spyOn( performance, 'now' );
      now.mockReturnValueOnce( start ).mockReturnValueOnce( end );
      const metering = new Metering( { traceId, prompt } );

      metering.bill( { usage: { inputTokens: 2 }, steps: [] } );
      now.mockRestore();

      expect( requestDetailsPassed().duration ).toBe( expected );
    } );

    it( 'keeps the duration of the billing call, not of a retried empty one', () => {
      const now = vi.spyOn( performance, 'now' );
      now.mockReturnValueOnce( 0 ).mockReturnValueOnce( 100 ).mockReturnValueOnce( 400 );
      const metering = new Metering( { traceId, prompt } );

      metering.bill();
      metering.bill( { usage: { inputTokens: 2 }, steps: [] } );
      now.mockRestore();

      expect( requestDetailsPassed().duration ).toBe( 400 );
    } );

    it( 'does not give the per-step usages the request details of the call', () => {
      const metering = new Metering( { traceId, prompt } );

      metering.bill( { usage: { inputTokens: 2 }, steps: [ stepWithHeaders( 2, { 'request-id': 'req-1' } ) ] } );

      expect( mocks.parseLLMUsage.mock.calls[0][0] ).toHaveProperty( 'requestDetails' );
      expect( mocks.parseLLMUsage.mock.calls[1][0] ).not.toHaveProperty( 'requestDetails' );
    } );
  } );

  it( 'records steps through a detached method reference', () => {
    const metering = new Metering( { traceId, prompt } );
    const record = metering.recordStep;

    record( step( 9 ) );
    metering.bill();

    expect( mocks.parseLLMUsage ).toHaveBeenCalledWith( expect.objectContaining( { steps: [ step( 9 ) ] } ) );
  } );

  it( 'attaches the usage, cost and legacy attributes to the trace', () => {
    const metering = new Metering( { traceId, prompt } );

    metering.bill( { usage: { inputTokens: 2 }, steps: [] } );

    expect( addEventActionWithContext ).toHaveBeenCalledTimes( 3 );
    expect( attributesOf( addEventActionWithContext.mock.calls ) ).toEqual( [ mockUsage, mockCost, mockLegacyCost ] );
    addEventActionWithContext.mock.calls.forEach( ( [ action, { id } ] ) => {
      expect( action ).toBe( EventAction.ADD_ATTR );
      expect( id ).toBe( traceId );
    } );
  } );

  it( 'emits the metering event and the legacy cost event with cloned payloads', () => {
    const metering = new Metering( { traceId, prompt } );

    metering.bill( { usage: { inputTokens: 2 }, steps: [] } );

    expect( eventNames( stepEventBus.emit.mock.calls ) ).toEqual( [ BusEventType.LLM_METERING, BusEventType.LLM_COST_LEGACY ] );

    const [ [ , meteringPayload ], [ , legacyPayload ] ] = stepEventBus.emit.mock.calls;
    expect( meteringPayload ).toEqual( { callId: traceId, cost: mockCost, usage: mockUsage } );
    expect( meteringPayload.usage ).not.toBe( mockUsage );
    expect( legacyPayload ).toEqual( mockLegacyCost );
    expect( legacyPayload ).not.toBe( mockLegacyCost );
  } );

  it( 'bills only once', () => {
    const metering = new Metering( { traceId, prompt } );

    metering.bill( { usage: { inputTokens: 2 }, steps: [] } );
    metering.bill( { usage: { inputTokens: 2 }, steps: [] } );

    expect( mocks.parseLLMUsage ).toHaveBeenCalledTimes( 1 );
    expect( stepEventBus.emit ).toHaveBeenCalledTimes( 2 );
    expect( addEventActionWithContext ).toHaveBeenCalledTimes( 3 );
  } );

  it( 'returns a copy of the billed cost and usage', () => {
    const metering = new Metering( { traceId, prompt } );

    const billed = metering.bill( { usage: { inputTokens: 2 }, steps: [] } );

    expect( billed ).toEqual( { cost: mockCost, usage: mockUsage } );
    expect( billed.cost ).not.toBe( metering.attributes.cost );
    expect( billed.usage ).not.toBe( metering.attributes.usage );
  } );

  it( 'returns the same cost and usage on later calls', () => {
    const metering = new Metering( { traceId, prompt } );

    metering.bill( { usage: { inputTokens: 2 }, steps: [] } );

    expect( metering.bill() ).toEqual( { cost: mockCost, usage: mockUsage } );
  } );

  it( 'returns null cost and usage when there is nothing to bill', () => {
    const metering = new Metering( { traceId, prompt } );

    expect( metering.bill() ).toEqual( { cost: null, usage: null } );
  } );

  it( 'ignores records that arrive after billing', () => {
    const metering = new Metering( { traceId, prompt } );

    metering.recordStep( step( 1 ) );
    metering.bill();

    metering.recordStep( step( 99 ) );
    metering.bill( { usage: { inputTokens: 99 }, steps: [ step( 99 ) ] } );

    expect( mocks.parseLLMUsage ).toHaveBeenCalledTimes( 2 );
    expect( mocks.parseLLMUsage ).toHaveBeenCalledWith( expect.objectContaining( { steps: [ step( 1 ) ] } ) );
  } );

  it( 'stays open when billed before anything was recorded', () => {
    const metering = new Metering( { traceId, prompt } );

    metering.bill();

    expect( mocks.parseLLMUsage ).not.toHaveBeenCalled();

    metering.bill( { usage: { inputTokens: 2 }, steps: [ step( 2 ) ] } );

    expect( mocks.parseLLMUsage ).toHaveBeenCalledTimes( 2 );
    expect( metering.attributes.cost ).toBe( mockCost );
  } );

  it( 'stays open when the response reports neither usage nor steps', () => {
    const metering = new Metering( { traceId, prompt } );

    metering.bill( { steps: [] } );

    expect( mocks.parseLLMUsage ).not.toHaveBeenCalled();

    metering.recordStep( step( 3 ) );
    metering.bill();

    expect( mocks.parseLLMUsage ).toHaveBeenCalledWith( expect.objectContaining( { steps: [ step( 3 ) ] } ) );
  } );

  it( 'skips costing, attributes and events when the recorded usage cannot be parsed', () => {
    mocks.parseLLMUsage.mockReturnValue( null );
    const metering = new Metering( { traceId, prompt } );

    metering.recordStep( step( 2 ) );
    metering.bill();

    expect( mocks.calculateCosts ).not.toHaveBeenCalled();
    expect( addEventActionWithContext ).not.toHaveBeenCalled();
    expect( stepEventBus.emit ).not.toHaveBeenCalled();
    expect( metering.attributes ).toEqual( { usage: null, cost: null, legacy: null } );
  } );

  it( 'bills from the provider step cost extractor and skips models.dev and legacy', () => {
    const extractStepCost = vi.fn();
    const response = {
      usage: { inputTokens: 2, outputTokens: 1 },
      steps: [ { usage: { inputTokens: 2 }, providerMetadata: { openrouter: { usage: { cost: 0.42 } } } } ]
    };
    mocks.getStepCostExtractorForProvider.mockReturnValue( extractStepCost );
    const metering = new Metering( {
      traceId,
      prompt: { name: 'writer@v1', config: { provider: 'openrouter', model: 'deepseek/x' } }
    } );

    metering.bill( response );

    expect( mocks.getStepCostExtractorForProvider ).toHaveBeenCalledWith( 'openrouter' );
    expect( mocks.calculateProviderCosts ).toHaveBeenCalledWith( {
      usage: mockUsage,
      steps: response.steps,
      response,
      extractor: extractStepCost
    } );
    expect( mocks.calculateCosts ).not.toHaveBeenCalled();
    expect( mocks.calculateLegacyCosts ).not.toHaveBeenCalled();
    expect( mocks.convertCostToLegacy ).not.toHaveBeenCalled();
    expect( attributesOf( addEventActionWithContext.mock.calls ) ).toEqual( [ mockUsage, mockProviderCost ] );
    expect( eventNames( stepEventBus.emit.mock.calls ) ).toEqual( [ BusEventType.LLM_METERING ] );
    expect( metering.attributes ).toEqual( { usage: mockUsage, cost: mockProviderCost, legacy: null } );
  } );

  it( 'bills provider cost from recorded steps when there is no response', () => {
    const extractStepCost = vi.fn();
    const recorded = [
      { usage: { inputTokens: 2 }, providerMetadata: { openrouter: { usage: { cost: 0.1 } } } },
      { usage: { inputTokens: 1 }, providerMetadata: { openrouter: { usage: { cost: 0.2 } } } }
    ];
    mocks.getStepCostExtractorForProvider.mockReturnValue( extractStepCost );
    const metering = new Metering( {
      traceId,
      prompt: { name: 'writer@v1', config: { provider: 'openrouter', model: 'deepseek/x' } }
    } );

    recorded.forEach( metering.recordStep );
    metering.bill();

    expect( mocks.calculateProviderCosts ).toHaveBeenCalledWith( {
      usage: mockUsage,
      steps: recorded,
      response: null,
      extractor: extractStepCost
    } );
    expect( mocks.calculateCosts ).not.toHaveBeenCalled();
    expect( mocks.calculateLegacyCosts ).not.toHaveBeenCalled();
    expect( metering.attributes ).toEqual( { usage: mockUsage, cost: mockProviderCost, legacy: null } );
  } );

  it( 'passes the response through for provider cost step fallback', () => {
    const extractStepCost = vi.fn();
    const response = {
      usage: { inputTokens: 2 },
      steps: [],
      finalStep: { providerMetadata: { openrouter: { usage: { cost: 0.42 } } } }
    };
    mocks.getStepCostExtractorForProvider.mockReturnValue( extractStepCost );
    const metering = new Metering( {
      traceId,
      prompt: { name: 'writer@v1', config: { provider: 'openrouter', model: 'deepseek/x' } }
    } );

    metering.bill( response );

    expect( mocks.calculateProviderCosts ).toHaveBeenCalledWith( {
      usage: mockUsage,
      steps: [],
      response,
      extractor: extractStepCost
    } );
    expect( mocks.calculateCosts ).not.toHaveBeenCalled();
  } );

  it( 'reports usage with a null cost when costing yields nothing', () => {
    mocks.calculateCosts.mockReturnValue( null );
    const metering = new Metering( { traceId, prompt } );

    metering.bill( { usage: { inputTokens: 2 }, steps: [] } );

    expect( mocks.convertCostToLegacy ).not.toHaveBeenCalled();
    expect( attributesOf( addEventActionWithContext.mock.calls ) ).toEqual( [ mockUsage ] );
    expect( eventNames( stepEventBus.emit.mock.calls ) ).toEqual( [ BusEventType.LLM_METERING ] );
    expect( stepEventBus.emit.mock.calls[0][1] ).toEqual( { callId: traceId, cost: null, usage: mockUsage } );
  } );

  it( 'skips the legacy payload when the conversion yields nothing', () => {
    mocks.convertCostToLegacy.mockReturnValue( null );
    const metering = new Metering( { traceId, prompt } );

    metering.bill( { usage: { inputTokens: 2 }, steps: [] } );

    expect( attributesOf( addEventActionWithContext.mock.calls ) ).toEqual( [ mockUsage, mockCost ] );
    expect( eventNames( stepEventBus.emit.mock.calls ) ).toEqual( [ BusEventType.LLM_METERING ] );
  } );

  it( 'never throws when parsing the usage fails', () => {
    mocks.parseLLMUsage.mockImplementation( () => {
      throw new Error( 'bad usage' );
    } );
    const metering = new Metering( { traceId, prompt } );

    metering.recordStep( step( 2 ) );
    expect( metering.bill() ).toEqual( { cost: null, usage: null } );

    expect( mocks.logger.error ).toHaveBeenCalledWith( 'Metering failed', { namespace: 'LLM', error: 'bad usage' } );
    expect( stepEventBus.emit ).not.toHaveBeenCalled();
    expect( addEventActionWithContext ).not.toHaveBeenCalled();
  } );

  it( 'never throws when costing throws, and reports no cost', () => {
    mocks.calculateCosts.mockThrowOnce( new Error( 'pricing unavailable' ) );
    const metering = new Metering( { traceId, prompt } );

    expect( metering.bill( { usage: { inputTokens: 2 }, steps: [] } ) ).toEqual( { cost: null, usage: null } );

    expect( mocks.logger.error ).toHaveBeenCalledWith( 'Metering failed', { namespace: 'LLM', error: 'pricing unavailable' } );
    expect( stepEventBus.emit ).not.toHaveBeenCalled();
    expect( addEventActionWithContext ).not.toHaveBeenCalled();
    expect( metering.attributes ).toEqual( { usage: mockUsage, cost: null, legacy: null } );
  } );
} );

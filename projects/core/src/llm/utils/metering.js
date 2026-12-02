import { parseLLMUsage } from './usage.js';
import { calculateCosts, calculateLegacyCosts } from './cost.js';
import { calculateProviderCosts } from './provider_cost.js';
import { getStepCostExtractorForProvider } from '../ai_provider.js';
import { stepEventBus } from '#bus';
import { addEventActionWithContext, EventAction } from '#tracing';
import { Logger } from '#runtime_logger';
import { convertCostToLegacy } from './legacy_cost_attribute.js';
import { parseRequestDetails } from './request_details.js';
import { BusEventType } from '#consts';

/**
 * Collects the usage of a single LLM call and bills it once.
 *
 * Steps are recorded as the SDK lifecycle reports them, and the response is handed to `bill()` by
 * the paths that have one, so a call that throws after the model ran is still billed for what it
 * spent. `bill()` parses the usage, costs it, attaches both as trace attributes and emits the
 * metering events; it never throws.
 */
export class Metering {
  #recordedSteps = [];
  #billed = false;
  #startedAt;
  #prompt;
  #traceId;
  #toolIdsByName;
  #attributes = {
    usage: null,
    cost: null,
    legacy: null
  };

  #createAttributes( { usage, steps, requestDetails, response } ) {
    const baseUsageArgs = {
      prompt: this.#prompt,
      toolIdsByName: this.#toolIdsByName
    };
    // Only the call-level usage carries the request details; the per-step usages feed the tiered cost items only
    const totalUsage = parseLLMUsage( { ...baseUsageArgs, usage, steps, requestDetails } );

    this.#attributes.usage = totalUsage;
    if ( !this.#attributes.usage ) {
      return;
    }

    const extractStepCost = getStepCostExtractorForProvider( this.#prompt?.config?.provider );
    if ( extractStepCost ) {
      // Provider-reported path: never models.dev, and legacy cost is unsupported
      this.#attributes.cost = calculateProviderCosts( {
        usage: this.#attributes.usage,
        steps,
        response,
        extractor: extractStepCost
      } );
      return;
    }

    const stepsUsage = steps.map( step => parseLLMUsage( { ...baseUsageArgs, usage: step.usage, steps: [ step ] } ) );

    this.#attributes.cost = calculateCosts( this.#attributes.usage, stepsUsage );

    if ( this.#attributes.cost ) {
      // @TEMP Preserve the deprecated event and trace attribute for legacy consumers.
      const legacyCost = calculateLegacyCosts( this.#attributes.usage );
      this.#attributes.legacy = convertCostToLegacy( legacyCost );
    }
  }

  #attachAttributes() {
    if ( this.#attributes.usage ) {
      addEventActionWithContext( EventAction.ADD_ATTR, { id: this.#traceId, details: this.#attributes.usage } );
    }
    if ( this.#attributes.cost ) {
      addEventActionWithContext( EventAction.ADD_ATTR, { id: this.#traceId, details: this.#attributes.cost } );
    }
    if ( this.#attributes.legacy ) {
      addEventActionWithContext( EventAction.ADD_ATTR, { id: this.#traceId, details: this.#attributes.legacy } );
    }
  }

  #emitEvents() {
    if ( this.#attributes.usage ) {
      stepEventBus.emit( BusEventType.LLM_METERING, structuredClone( {
        callId: this.#traceId,
        cost: this.#attributes.cost,
        usage: this.#attributes.usage
      } ) );
    }
    if ( this.#attributes.legacy ) {
      stepEventBus.emit( BusEventType.LLM_COST_LEGACY, structuredClone( this.#attributes.legacy ) );
    }
  }

  /**
   * @param {object} args
   * @param {string} args.traceId - Trace event the usage and cost attributes are attached to
   * @param {object} args.prompt - Loaded prompt (`config.provider` / `config.model` used for cost)
   * @param {Record<string, string>} [args.toolIdsByName] - Provider tool ids keyed by configured name
   */
  constructor( { traceId, prompt, toolIdsByName } ) {
    this.#traceId = traceId;
    this.#prompt = prompt;
    this.#toolIdsByName = toolIdsByName;
    this.#startedAt = performance.now();
  }

  /**
   * Records a completed step, used as the usage source when the call ends without a response.
   *
   * @param {object} step - AI SDK step
   */
  recordStep = step => {
    if ( !this.#billed ) {
      this.#recordedSteps.push( step );
    }
  };

  /**
   * Bills the recorded usage: parses it, costs it, attaches the trace attributes and emits the
   * metering events. Later calls and later records are ignored, so it is safe to call from every
   * path that can end the call. Read the result from `attributes`.
   *
   * An empty collector is not a final answer: the SDK reports a stream error before the steps that
   * preceded it, so billing stays open until there is usage or a step to report.
   *
   * @param {object} [response] - AI SDK response, whose aggregate usage and steps take precedence
   *   over the recorded steps; omitted by the paths that end without one
   * @returns {object} The generate attributes: cost and usage
   */
  bill = ( response = null ) => {
    if ( this.#billed ) {
      return structuredClone( { cost: this.#attributes.cost, usage: this.#attributes.usage } );
    }

    const emptyResponse = { cost: null, usage: null };

    try {
      const duration = Math.ceil( performance.now() - this.#startedAt );
      const responseSteps = response?.steps;
      const steps = Array.isArray( responseSteps ) && responseSteps.length > 0 ? responseSteps : this.#recordedSteps;
      const usage = response?.usage;

      if ( !usage && steps.length === 0 ) {
        return emptyResponse;
      }

      const requestsHeaders = steps.length > 0 ?
        steps.map( step => step?.response?.headers ) :
        ( response?.responses ?? [] ).map( r => r?.headers );
      const requestDetails = parseRequestDetails( { requestsHeaders, duration } );

      this.#billed = true;

      this.#createAttributes( { usage, steps, requestDetails, response } );
      this.#attachAttributes();
      this.#emitEvents();

      return structuredClone( { cost: this.#attributes.cost, usage: this.#attributes.usage } );

    } catch ( error ) {
      Logger.error( 'Metering failed', { namespace: 'LLM', error: error?.message || String( error ) } );
      return emptyResponse;
    }
  };

  /**
   * Attributes produced by `bill()`; each one is null until billed, and stays null when there is
   * nothing to report.
   *
   * @returns {{ usage: object|null, cost: object|null, legacy: object|null }}
   */
  get attributes() {
    return this.#attributes;
  }
}

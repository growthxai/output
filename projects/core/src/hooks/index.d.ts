import type { Info } from '@temporalio/activity';
import type { HttpRequestCostEvent, HttpRequestEvent } from '../http/index.js';
import type { LLMGenerationMeteringEvent, LLMRequestEvent } from '../llm/index.js';

export interface WorkflowDetails {
  /**
   * ID of the Workflow, this can be set by the client during Workflow creation.
   * A single Workflow may run multiple times e.g. when scheduled with cron.
   */
  workflowId: string;
  /**
   * ID of a single Workflow run
   */
  runId: string;
  /**
   * Workflow function's name
   */
  workflowType: string;
  /**
   * Parent Workflow info (present if this is a Child Workflow)
   */
  parent?: {
    /**
     * ID of the Workflow, this can be set by the client during Workflow creation.
     * A single Workflow may run multiple times e.g. when scheduled with cron.
     */
    workflowId: string;
    /**
     * ID of a single Workflow run
     */
    runId: string;
    /**
     * Namespace this Workflow is executing in
     */
    namespace: string;
  };
  /**
   * The root workflow execution, defined as follows:
   * 1. A workflow without a parent workflow is its own root workflow.
   * 2. A workflow with a parent workflow has the same root workflow as
   * its parent.
   *
   * When there is no parent workflow, i.e., the workflow is its own root workflow,
   * this field is `undefined`.
   *
   * Note that Continue-as-New (or reset) propagates the workflow parentage relationship,
   * and therefore, whether the new workflow has the same root workflow as the original one
   * depends on whether it had a parent.
   *
   */
  root?: {
    /**
     * ID of the Workflow, this can be set by the client during Workflow creation.
     * A single Workflow may run multiple times e.g. when scheduled with cron.
     */
    workflowId: string;
    /**
     * ID of a single Workflow run
     */
    runId: string;
  };
  /**
   * Run Id of the first Run in this Execution Chain
   */
  firstExecutionRunId: string;
  /**
   * The last Run Id in this Execution Chain
   */
  continuedFromExecutionRunId?: string;
  /**
   * Time at which this [Workflow Execution Chain](https://docs.temporal.io/workflows#workflow-execution-chain) was started
   */
  startTime: number;
  /**
   * Time at which the current Workflow Run started
   */
  runStartTime: number;
  /**
   * Starts at 1 and increments for every retry if there is a `retryPolicy`
   */
  attempt: number;
  /**
   * Temporal search attributes set on this workflow execution, if any. Datetime values are ISO strings.
   * Uses the untyped form because `typedSearchAttributes` does not survive the sink/activity-header
   * serialization boundary (https://github.com/temporalio/sdk-typescript/issues/1635).
   */
  searchAttributes?: Record<string, string[] | number[] | boolean[]>;
}

/**
 * Common hook payload fields
 */
export interface HookPayloadBase {
  /** UUID v4 stamped per emit. Stable per-emit idempotency key. */
  eventId: string;
  /** Timestamp of the event */
  eventDate: number;
}

/**
 * Common hook payload fields for events associated with an workflow.
 */
export interface WorkflowPayloadBase extends HookPayloadBase {
  /** Information about the current workflow execution */
  workflowDetails: WorkflowDetails;
}

/**
 * Payload passed to the onWorkflowStart() handler when a workflow run begins.
 */
export type WorkflowStartHookPayload = WorkflowPayloadBase;

/**
 * Payload passed to the onWorkflowEnd() handler when a workflow run completes successfully.
 */
export type WorkflowEndHookPayload = WorkflowPayloadBase;

/**
 * Payload passed to the onWorkflowError() handler when a workflow run fails.
 */
export interface WorkflowErrorHookPayload extends WorkflowPayloadBase {
  /**
   * Workflow error rehydrated after crossing the Temporal sandbox boundary.
   * Preserves `name`, `message`, `cause`, and other enumerable properties from
   * the serialized form; it is a reconstructed `Error`, not the original class.
   * Extra fields are present at runtime but not on the `Error` type — narrow or
   * cast in TypeScript when you need them.
   */
  error: Error;
}

/**
 * Common hook payload fields for events associated with an activity.
 */
export interface ActivityPayloadBase extends HookPayloadBase {
  /** Information about the current workflow execution */
  workflowDetails: WorkflowDetails;
  /** Temporal's activityInfo(). */
  activityInfo: Info;
  /** Output component kind for the activity, e.g. step, evaluator, or internal_step. */
  outputActivityKind: string;
}

/**
 * Payload passed to the onActivityStart() handler when an activity starts.
 */
export type ActivityStartHookPayload = ActivityPayloadBase;

/**
 * Payload passed to the onActivityEnd() handler when an activity completes successfully.
 */
export type ActivityEndHookPayload = ActivityPayloadBase;

/**
 * Payload passed to the onActivityError() handler when an activity fails.
 */
export interface ActivityErrorHookPayload extends ActivityPayloadBase {
  /** The error thrown. */
  error: Error;
  /**
   * Whether the application failure flag or activity retry policy makes the error non-retryable.
   * False, with a warning in the log, if this check on the built application failure throws.
   */
  nonRetryable: boolean;
}

/**
 * Payload passed to the onError() handler when a workflow, activity or runtime error occurs.
 */
export type ErrorHookPayload =
  ( WorkflowPayloadBase & {
    /** Workflow error origin. */
    source: 'workflow';
    /**
     * Workflow error rehydrated after crossing the Temporal sandbox boundary.
     * Preserves `name`, `message`, `cause`, and other enumerable properties from
     * the serialized form; it is a reconstructed `Error`, not the original class.
     * Extra fields are present at runtime but not on the `Error` type — narrow or
     * cast in TypeScript when you need them.
     */
    error: Error;
  } ) |
  ( ActivityErrorHookPayload & {
    /** Activity error origin. */
    source: 'activity';
  } ) |
  ( HookPayloadBase & {
    /** Worker runtime error origin. */
    source: 'runtime';
    /** The original error instance. */
    error: Error;
  } );

/**
 * Common hook payload fields for events that can be emitted inside or outside an activity.
 * The activity fields are present only when the event was emitted from an activity.
 */
export interface OptionalActivityPayloadBase extends HookPayloadBase {
  /** Information about the current workflow execution, when emitted from an activity. */
  workflowDetails?: WorkflowDetails;
  /** Temporal's activityInfo(), when emitted from an activity. */
  activityInfo?: Info;
  /** Output component kind, when emitted from an activity. */
  outputActivityKind?: string;
}

/**
 * Payload passed to the onHttpRequest() handler after an HTTP request.
 */
export interface HttpRequestHookPayload extends OptionalActivityPayloadBase {
  /** The request event */
  payload: HttpRequestEvent;
}

/**
 * Payload passed to the onHttpCost() handler when a cost is attached to an HTTP request.
 */
export interface HttpCostHookPayload extends OptionalActivityPayloadBase {
  /** The request cost event */
  payload: HttpRequestCostEvent;
}

/**
 * Payload passed to the onLLMRequest() handler after an LLM call.
 */
export interface LLMRequestHookPayload extends OptionalActivityPayloadBase {
  /** The LLM call event */
  payload: LLMRequestEvent;
}

/**
 * Payload passed to the onLLMMetering() handler when an LLM call is billed.
 */
export interface LLMMeteringHookPayload extends OptionalActivityPayloadBase {
  /** The usage and cost event */
  payload: LLMGenerationMeteringEvent;
}

/** Framework metadata, optional activity context, and the emitted payload. */
export interface ExternalHookPayload<TPayload = unknown> extends OptionalActivityPayloadBase {
  /** The emitted payload */
  payload: TPayload | undefined;
}

/**
 * ============================================================
 * Error
 * ============================================================
 */

/**
 * Register a handler to be invoked on workflow, activity or runtime errors.
 *
 * @param handler - Function called with the error payload.
 */
export declare function onError( handler: ( payload: ErrorHookPayload ) => void ): void;

/**
 * ============================================================
 * Workflow Life-cycle
 * ============================================================
 */

/**
 * Register a handler to be invoked when a workflow run starts.
 *
 * Excludes the $catalog internal workflow.
 *
 * @param handler - Function called with the workflow start payload.
 */
export declare function onWorkflowStart( handler: ( payload: WorkflowStartHookPayload ) => void ): void;

/**
 * Register a handler to be invoked when a workflow run completes successfully.
 *
 * Excludes the $catalog internal workflow.
 *
 * @param handler - Function called with the workflow end payload.
 */
export declare function onWorkflowEnd( handler: ( payload: WorkflowEndHookPayload ) => void ): void;

/**
 * Register a handler to be invoked when a workflow run fails.
 *
 * Excludes the $catalog internal workflow.
 *
 * @param handler - Function called with the workflow error payload.
 */
export declare function onWorkflowError( handler: ( payload: WorkflowErrorHookPayload ) => void ): void;

/**
 * ============================================================
 * Activity Life-cycle
 * ============================================================
 */

/**
 * Register a handler to be invoked when an activity starts.
 *
 * @param handler - Function called with the activity start payload.
 */
export declare function onActivityStart( handler: ( payload: ActivityStartHookPayload ) => void ): void;

/**
 * Register a handler to be invoked when an activity completes successfully.
 *
 * @param handler - Function called with the activity end payload.
 */
export declare function onActivityEnd( handler: ( payload: ActivityEndHookPayload ) => void ): void;

/**
 * Register a handler to be invoked when an activity fails.
 *
 * @param handler - Function called with the activity error payload.
 */
export declare function onActivityError( handler: ( payload: ActivityErrorHookPayload ) => void ): void;

/**
 * ============================================================
 * In-Activity Events
 * ============================================================
 */

/**
 * Register a handler to be invoked after each HTTP request made with `@outputai/core/http`, on success, error status or network failure.
 *
 * @param handler - Function called with the request event.
 */
export declare function onHttpRequest( handler: ( payload: HttpRequestHookPayload ) => void ): void;

/**
 * Register a handler to be invoked when a cost is attached to an HTTP request with `addRequestCost()`.
 *
 * @param handler - Function called with the request cost event.
 */
export declare function onHttpCost( handler: ( payload: HttpCostHookPayload ) => void ): void;

/**
 * Register a handler to be invoked once per LLM call made with `@outputai/core/llm`, on success or error.
 * The payload can contain PII in the prompt and response; redact before logging or sending to a third party.
 *
 * @param handler - Function called with the call's prompt, response or error, usage and cost.
 */
export declare function onLLMRequest( handler: ( payload: LLMRequestHookPayload ) => void ): void;

/**
 * Register a handler to be invoked when an LLM call made with `@outputai/core/llm` is billed.
 *
 * @param handler - Function called with the call's normalized usage and cost.
 */
export declare function onLLMMetering( handler: ( payload: LLMMeteringHookPayload ) => void ): void;

/**
 * ============================================================
 * Custom Events
 * ============================================================
 */

/**
 * Emit a custom event from the current activity.
 *
 * Pass a function to build the payload only when at least one `on()` handler is listening.
 * Handlers always receive the resolved value under `payload`.
 *
 * @param eventName - The name of the event to emit.
 * @param payload - Optional value, or a factory that returns it, forwarded to on() handlers.
 */
export declare function emit<TPayload = unknown>(
  eventName: string,
  payload?: TPayload | ( () => TPayload )
): boolean;

/**
 * Register a handler to be invoked when a given event happens
 *
 * The SDK event names `http:request`, `cost:http:request`, `llm:generation:metering` and `cost:llm:request` are deprecated and log a warning.
 * Use `onHttpRequest()`, `onHttpCost()` and `onLLMMetering()` instead.
 *
 * @param eventName - The name of the event to subscribe
 * @param handler - Function called with the event payload
 */
export declare function on<TPayload = unknown>(
  eventName: string,
  handler: ( event: ExternalHookPayload<TPayload> ) => void
): void;

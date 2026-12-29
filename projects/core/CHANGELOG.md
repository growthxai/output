# @outputai/core

## 0.19.1

## 0.19.0

### Minor Changes

- 6a563b7: Added typed hooks for the SDK events in `@outputai/core/hooks`: `onHttpRequest`, `onHttpCost` and `onLLMMetering`. They receive the same envelope and payload as the matching `on()` events, typed, so handlers need no type imports. See [Hooks](https://docs.output.ai/packages/core#hooks).

  Added the `onLLMRequest` hook, which fires once per LLM call made with `@outputai/core/llm`, on success or error. Its payload carries what the trace records for the call, without reading trace files. The prompt and response can contain PII; redact before logging or sending to a third party. See [LLM request events](https://docs.output.ai/packages/core/llm#llm-request-events).

  - `operation`: the function that made the call, such as `generateText`, `streamText` or `Agent.generate`.
  - `prompt`: a copy of the prompt.
  - `response` on success: the steps of the response, plus the parsed `output` for structured output; image data is reduced to size and media type.
  - `error` on failure: the serialized error.
  - `attributes`: the billed usage and cost.
  - `callId` and `durationMs`.

  Added `callId` to the `onLLMMetering` payload, matching the `callId` of the `onLLMRequest` event of the same call.

  Added `error` to the HTTP request event payload when the request fails, with the serialized network error.

  Deprecated listening to SDK events by name with `on()`. Registering a handler for one of these names logs a warning:

  - `on('http:request')`: use `onHttpRequest()`. Same payload.
  - `on('cost:http:request')`: use `onHttpCost()`. Same payload.
  - `on('llm:generation:metering')`: use `onLLMMetering()`. Same payload.
  - `on('cost:llm:request')`: use `onLLMMetering()`. The payload changes from `LLMUsageEvent` to `LLMGenerationMeteringEvent`: read `payload.cost?.total` instead of `payload.total`. See [Legacy LLM request cost](https://docs.output.ai/costs/cost-events#legacy-llm-request-cost).

  Updated `emit()` so the second argument may be a factory `() => payload`. The factory runs only when at least one `on()` handler is listening; handlers still receive the resolved value under `payload`. See [Hooks](https://docs.output.ai/packages/core#hooks).

  Fixed custom `emit()` of the reserved SDK event names (`http:request`, `cost:http:request`, `llm:generation:metering`, `cost:llm:request`) never reaching `on()` handlers for those names: those listeners bind the SDK bus, while `emit()` always publishes on the custom bus. Do not emit these names for custom events; pick a different name. See [Hooks](https://docs.output.ai/packages/core#hooks).

- fcc012f: Changed the worker to load, decrypt and cache the global credentials file at startup, through the same path as later reads, so when that file exists, a missing, wrong or malformed decryption key fails startup instead of the first credential read.
  - Deploys that ship the encrypted credentials file without a valid key now crash-loop after upgrading. See the [v0.18.0 to v0.19.0 migration guide](https://docs.output.ai/migrations/v0.18.0-to-v0.19.0).
- cab28c0: Added opt-in OpenTelemetry export to the worker. Set `OUTPUT_OTEL_ENABLED=true` and the worker exports Temporal's workflow and step spans over OTLP/HTTP to the backend in `OTEL_EXPORTER_OTLP_ENDPOINT`, such as Jaeger, Honeycomb or Grafana Tempo. See the [OpenTelemetry guide](https://docs.output.ai/operations/opentelemetry).
  - Reads the standard `OTEL_*` variables for the endpoint, headers, service name and resource attributes.
  - Nests the spans you create with `@opentelemetry/api` in steps and in step hooks under the step's span.
  - Exports the queued spans on shutdown, in parallel with the hook callbacks, for up to `OUTPUT_OTEL_FLUSH_TIMEOUT_MS` (5 seconds by default).

### Patch Changes

- caf080d: Removed the `activities` key from each workflow in the workflow catalog. It was always an empty array, and `GET /workflow/catalog` and `GET /workflow/catalog/{id}` no longer return it.

  Changed the workflow catalog to list workflows sorted by name.

  Updated the API reference for the catalog endpoints to document the catalog's `workflowNames`, which maps each workflow name and alias to the workflow it resolves to.

- caf080d: Changed when the worker restarts the catalog workflow: it now compares a hash of the published catalog and the Output version instead of a hash of the project's source files. Edits that don't change any workflow definition, such as a prompt or a step's implementation, no longer restart the catalog workflow, and upgrading Output does.

  Removed the `folder-hash` dependency.

- 22b9024: Added pending hook callbacks to the periodic worker telemetry log, which `OUTPUT_WORKER_TELEMETRY_INTERVAL_MS` turns on. The new `pendingHooks` field shows how many callbacks are still running and how long they have been running, so a slow hook destination shows up in the logs before it grows the worker's memory.
  - Reports `count`, `averageAgeMs` and `oldestAgeMs` across all hooks. The ages are `null` when no callback is pending.
  - Breaks the same values down by hook name under `perName`.
- a346a63: Fixed projects that share one `@outputai/core` install bundling each other's workflows and options, for example in a monorepo or in parallel `output-worker --check` runs.

  Fixed the worker failing to bundle when `@outputai/core` is installed on a read-only file system. The worker no longer writes generated files inside the package.

- e097b97: Fixed a worker that fails to start replacing the published catalog:

  - A bad workflow import now fails before connecting to Temporal.
  - Other worker startup errors, for example an invalid `TEMPORAL_MAX_*` value, now fail before publishing the catalog.

  Updated `output-worker --check` to cover more of the worker startup:

  - Prints the worker startup logs and the webpack error naming the offending module.
  - Loads the project's hook files, without triggering `onError`, so a broken hook file fails the check.

  Fixed Temporal's last log messages being dropped when the worker exits quickly.

## 0.18.1

## 0.18.0

### Minor Changes

- db2d5a9: Removed the optional `executionTimeMs` field from `LastOutput` and `LastEval`, and from `LastOutputSchema` and `LastEvalSchema`, in `@outputai/core/evals`. Nothing read it. Dataset files that still contain it load without error, because the schemas ignore unknown keys. TypeScript code that sets the field on a `LastOutput` or `LastEval` must drop it, since it is now an unknown property.
- 488096d: Added an optional `extractStepCost` function on `registerProvider`. You pass a function that receives each AI SDK step's `providerMetadata` and returns the dollar amount the gateway charged for that step (or `null` when missing). Metering calls it once per step at bill time, sums the amounts, and writes an `LLMGenerationCost` with `pricingSource: "provider"`. When the function is set for a provider, that provider never uses `models.dev`, has no items and never emits the legacy `cost:llm:request` event. Catalog-priced calls now also include `pricingSource: "models.dev"`.
- 6d6f582: Moved `models.dev` pricing off the LLM billing path onto a Temporal worker background retriever, so LLM call cost calculation are always based on cache. The `pricingFreshness` value `live` was removed, keeping only `cached`, `stale`, or `snapshot`. Until the worker's first successful refresh, costs use the bundled snapshot.

  Updated shutdown logs to include the new service `LLMPricingRetriver` and other small cosmetic message updates.

## 0.17.0

### Minor Changes

- a116929: Changed the worker to exit `0` when a signal shutdown abandons in-flight work at `TEMPORAL_SHUTDOWN_FORCE_TIME`, instead of `1`. A service failing to stop is logged as a `... failed` warning and no longer affects the exit code, so a routine deploy no longer reports a failure.

  Changed Temporal's `Worker failed` log for an expired shutdown force time from an error to a warning. It is dropped when `OUTPUT_TEMPORAL_LOG_LEVEL` is `ERROR`.

  Changed `OUTPUT_TEMPORAL_LOG_LEVEL` to be validated at startup. It stays case-insensitive, and an invalid value now fails the worker.

  Added shutdown logs: `Shutting down` with the grace, force and hook flush times, a duration on every service stop, and `shutdownDurationMs` on `Bye`. Added a startup warning when the force time is not bigger than the grace time.

- 219890f: Added `promptName` and `requestDetails` to `LLMGenerationUsage` and `LLMGenerationCost`, so both the `llm:generation:metering` event and the `llm:generation:usage` and `llm:generation:cost` trace attributes carry them for text, streaming, Agent, and image calls. Use `promptName` to group usage and cost by prompt.

  `requestDetails` (new `LLMRequestDetails` type) holds `ids`, the provider request ID of every request in request order, read from the `request-id` response header and then `x-request-id`, and empty when the provider exposes neither; `count`, the number of provider requests; and `duration`, the milliseconds, rounded up, from the start of the call until billing starts. The legacy `cost:llm:request` event and `llm:usage` attribute are unchanged.

### Patch Changes

- a116929: Fixed Temporal worker logs showing `error: {}` by serializing `Error` values in Temporal log metadata, so failures like `Worker failed` now log their message and stack.
- a7e9891: Fixed `Logger` throwing `Activity context not initialized` when called on a worker outside an activity, such as from lifecycle hooks (`onWorkflowEnd`, `onWorkflowError`). These logs are now emitted without activity fields instead of being lost.
- 54f6ba3: Fixed LLM cost status for calls with reasoning tokens. A reasoning item with no separate reasoning rate in the pricing catalog is now priced at the output rate with item status `ok`, instead of `fallback`, so these calls (Anthropic, OpenAI and Gemini thinking models) are `precise` rather than `imprecise`. Cache read and cache write items without their own rate still fall back to the input rate and still mark the cost `imprecise`.
- 25ff32e: Fixed the error serializer splitting an emoji in two when it truncated a long string, which left an unpaired UTF-16 surrogate in the serialized error. A string the serializer cuts now ends before the whole character. Content that is not cut is not changed.

  Changed the serialized RegExp sources, function names and buffer type names to go through the same truncation as other strings. They had no length limit before, so a very long one is now cut at 16,384 characters and ends with the `... [N more characters omitted]` marker.

## 0.16.0

### Minor Changes

- 2156c4b: Folded `@outputai/llm` as a feature of `@outputai/core`, under the `@outputai/core/llm` entry point. Usage is the same: replace `@outputai/llm` imports with `@outputai/core/llm`. The `@outputai/llm` package is no longer published. Other changes are:

  - Added `ai` as a peer dependency of `@outputai/core`, and the built-in AI SDK providers (`@ai-sdk/amazon-bedrock`, `@ai-sdk/anthropic`, `@ai-sdk/azure`, `@ai-sdk/google-vertex`, `@ai-sdk/openai` and `@ai-sdk/perplexity`) as optional peer dependencies. Install the providers your prompts use; using a provider whose package is not installed throws a `FatalError` naming the package to install.
  - Changed `getProviderNames()` to list only the built-in providers whose package is installed, plus registered ones.
  - Updated the CLI project templates and agent instructions to use `@outputai/core/llm`, and added `@ai-sdk/anthropic` and `@ai-sdk/openai` to the project template.

  The `llm:generation:metering` and `cost:llm:request` events and the LLM trace attributes are unchanged.

- 91027b1: Added public type exports for HTTP fetch, workflow definitions, credential provider contexts, LLM calls and eval verification.
- c2756ea: Added per-request context-tier pricing for LLM models, including tier-specific input, output, cache-read and cache-write rates. Applied tiers are exposed on normalized cost items, and multi-step calls are priced separately per provider request.
- 755b932: Added usage and cost tracking for Anthropic and OpenAI provider-native web search, plus Google Search grounding pricing for Gemini 4. Each billed search is recorded as a `tools` item, priced separately from tokens, and included in the normalized generation cost total.
- 69acd83: Stopped publishing the `@outputai/output` umbrella package. Projects depend on `@outputai/core` and, as a dev dependency, `@outputai/cli` instead. Other changes are:

  - Changed the project template to depend on `@outputai/core` and `@outputai/cli` instead of `@outputai/output`.
  - Changed `output fix` to replace an `@outputai/output` dependency with `@outputai/core` in `dependencies` and `@outputai/cli` in `devDependencies`, at the same version.
  - Changed the `output update` warning about a version range that holds back the CLI so it no longer refers to `@outputai/output`.
  - Removed the internal `@outputai/core/sdk/helpers` and `@outputai/core/sdk/runtime` entry points.
  - Removed support for the `output-workflow-bundle` package export condition when bundling workflows.

- e254388: Folded `@outputai/http` as a feature of `@outputai/core`, under the `@outputai/core/http` entry point. Usage is the same: replace `@outputai/http` imports with `@outputai/core/http`. The `@outputai/http` package is no longer published. Other changes are:

  - Added `ky` and `undici` as peer dependencies of `@outputai/core`, and removed `undici` from its regular dependencies.
  - Added `HTTPRequestCount` and `HTTPRequestCost` to `@outputai/core/http`.
  - Updated the CLI project templates and agent instructions to use `@outputai/core/http`.
  - Changed verbose HTTP tracing (`OUTPUT_TRACE_HTTP_VERBOSE`) to record request and response bodies with the same parsing as `sendHttpRequest()`, so multipart bodies are now stored as base64.

  Changed `sendHttpRequest()` response body parsing when `responseOptions.includeBody` is `true`:

  - Changed XML, form-urlencoded and JavaScript content types to be returned as text instead of base64.
  - Changed empty or invalid JSON bodies to be returned as raw text instead of throwing.

- 5db73d3: Folded `@outputai/evals` as a feature of `@outputai/core`, under the `@outputai/core/evals` entry point. Replace `@outputai/evals` imports with `@outputai/core/evals`, except for the LLM judges, which moved to `@outputai/core/llm`. The `@outputai/evals` package is no longer published. Other changes are:

  - Moved `judgeVerdict`, `judgeScore`, `judgeBoolean`, `judgeLabel` and the `JudgeArgs` type to `@outputai/core/llm`. Their arguments and results are unchanged.
  - Removed `interpretResult`, `aggregateCaseVerdict`, `renderEvalOutput`, `computeExitCode`, `getEvalWorkflowName`, `isEvalWorkflow` and `getParentWorkflowName` from the public API. They were used internally by the eval workflow and the CLI.
  - Removed the internal Zod schemas from the public API. `DatasetSchema` and `EvalOutputSchema` are still exported, along with the `VERDICT` and `CRITICALITY` values and the eval types.
  - Changed the workflow bundler to replace steps and evaluators that are referenced as values in workflow files, rather than called, with their activity names, and to strip their imports. Previously their modules were bundled into the workflow sandbox when the file had no activity calls.
  - Removed `@outputai/evals` from `@outputai/cli`.

- fd6bb62: Added worker memory sizing diagnostics and deferred the workflow concurrency defaults to `@temporalio/worker`.

  ### Worker sizing startup log

  Added a `Worker sizing` record, logged once at startup with the thread pool size, `reuseV8Context`, the isolate count, the per-isolate heap limit, the heap all isolates could commit together, the host's memory limit, the resolved cache size, and the workflow task slot count.

  Warns when the projected heap exceeds the host's memory limit, and when there are more workflow task slots than cache entries, which causes tasks to evict each other's workflows and forces history replays.

  Accounts for `NODE_OPTIONS` heap caps applying per isolate rather than per process: a worker runs one V8 isolate on its main thread plus one per workflow thread, so the heap it can commit is a multiple of the cap.

  ### Periodic telemetry

  - Added `memory.nonMainHeap` (`rss - heapUsed`): resident memory outside the main isolate's live objects, including workflow thread heaps, Rust core allocations, and heap pages V8 has committed but not filled. Cached workflow memory is counted here.
  - Added `memory.heapSizeLimit`, the per-isolate heap ceiling, to each sample.
  - Renamed `memory.constrainedMemory` to `memory.memoryLimit` and changed what it reports. `process.constrainedMemory()` returns a sentinel near 2^64 rather than `0` when the process is unconstrained, so the old field was not usable outside a memory-capped container. `memoryLimit` falls back to the machine's total memory. Anything parsing the old field needs updating.

  ### Environment variables

  - Added `TEMPORAL_WORKFLOW_THREAD_POOL_SIZE`, the number of threads running workflow sandboxes, which sets the number of isolates. Unset by default.
  - Removed the `TEMPORAL_MAX_CACHED_WORKFLOWS` default of `1000`. When unset, the cache is sized from the isolate's heap limit instead of a fixed value. That formula assumes roughly 600 cached workflows per GB, so deployments with heavier payloads should set it explicitly.
  - Removed the `TEMPORAL_MAX_CONCURRENT_WORKFLOW_TASK_EXECUTIONS` default of `200`. When unset, it falls back to the upstream default of `40`.

### Patch Changes

- 17f6c8d: Removed the duplicated cause from step and workflow failures. The `ApplicationFailure` cause is now the error's own `.cause` instead of the error itself, so its message and stack are no longer encoded twice. As a result, wherever a failure's cause chain is exposed, such as API error responses, traces and logs, it is now one redundant level shorter.
- 606278c: Reduce worker memory usage by loading only the invoked workflow module into each cached Temporal workflow execution.
- eaacecf: Dependency updates:

  - `@hono/node-server`: `2.0.10` -> `2.1.3`, reached through `@modelcontextprotocol/sdk`
  - `@modelcontextprotocol/sdk`: `1.31.0` -> `1.32.0`, reached through `@anthropic-ai/claude-agent-sdk`
  - `body-parser`: `2.3.0` -> `2.4.0`, reached through `express`
  - `fast-uri`: `3.1.8` -> `3.1.9`, reached through `ajv`
  - `hono`: `4.13.10` -> `4.13.11`, reached through `@modelcontextprotocol/sdk`
  - `ip-address`: `10.7.2` -> `10.7.4`, reached through `@modelcontextprotocol/sdk`
  - `qs`: `6.16.0` -> `6.16.1`, reached through `express` and `body-parser`
  - `undici`: `7.29.1` -> `7.30.1`, reached through `@ai-sdk/provider-utils`
  - `undici`: `8.11.0` -> `8.12.3`, fixing Node's built-in `fetch` returning gzip response bodies undecoded after Undici is imported
  - `zod`: `4.6.5` -> `4.6.6`

  Peer dependency ranges:

  - `undici` min supported peer dependency version for `@outputai/core` is now `8.12.2`.
  - `zod` min supported peer dependency version for `@outputai/core` is now `4.6.6`.

## 0.15.0

### Minor Changes

- 51e8690: Folded `@outputai/credentials` as a feature of `@outputai/core`, under the `@outputai/core/credentials` entry point. Usage is the same, and credentials are still loaded during worker startup (after workflows are loaded). The `outputai.hookFiles` config is no longer necessary. Other changes are:

  - Updated the worker to fail startup when there are errors loading credentials.
  - Removed the `onBeforeWorkerStart` hook.

  The original `/credentials` behavior and interface were kept, with the exception of these changes:

  - Updated to use the encrypted YAML provider as the default.
  - Removed unused exports:
    - `getProvider`
    - `encryptedYamlProvider`
    - `GlobalContext`
    - `WorkflowContext`
  - Updated all typed errors to inherit from `FatalError`, so when thrown, they fail the workflow execution. This includes:
    - `MissingKeyError`
    - `MissingCredentialError`
    - `InvalidCredentialsKeyError`
    - `MalformedCredentialsKeyError`

- 46e7530: Added support for Temporal search attributes on workflow runs:

  - Added an optional `searchAttributes` map to `/workflow/run` and `/workflow/start`. Unregistered attributes or mistyped values return 400 and the workflow is not started.
  - Added a `--search-attributes` flag to `output workflow run` and `output workflow start`.
  - Added `workflowDetails.searchAttributes` to hook payloads, with `Datetime` values as ISO strings.
  - Updated child workflows to inherit their parent's search attributes, excluding Temporal system attributes.

## 0.14.0

### Minor Changes

- a4f6bd4: Fixed two defects that made trace trees merge or drop nodes.

  - Fixed activity trace event ids colliding across attempts and across workflows. Temporal numbers activity ids per workflow run and reuses them on retry, so every attempt of an activity shared one id, and a parent and its child workflow both produced an `act-1`. The tree builder merged the colliding entries: only the last attempt's input, error and timing survived, the LLM and HTTP calls of every attempt were listed as children of that one node, and a nested workflow's step surfaced a second time as a phantom node directly under the root. Activities are now traced as `<runId>:<activityId>:<attempt>`, so each attempt in each run is its own node with its own input, output or error, timing and children.
  - Fixed webhook trace events being parented on the parent workflow's run id. In a root workflow the event had no parent and was dropped from the trace file; in a child workflow it landed beside the child instead of inside it. These events now parent on the running workflow. A wait whose `resume` signal never arrives is traced as a `webhook` node with a null `endedAt`.

### Patch Changes

- 3d517c0: Changed the worker to exit `1` on any shutdown failure, including in-flight work that did not finish before `TEMPORAL_SHUTDOWN_FORCE_TIME`. v0.13.0 exempted an abandoned drain from the failure exit code, which never took effect in practice.
- 38c895c: Updated error serialization to keep only `name`, `message`, `code` and `stack` for `DOMException` values, instead of also projecting the 25 legacy numeric constants their prototype carries. Aborted operations, whose reason is usually a `DOMException`, now read like any other error in traces and logs.

## 0.13.0

### Minor Changes

- 4f4bf8f: Hardened worker startup and shutdown around the catalog workflow.

  - Changed catalog reconciliation to terminate a stale catalog instead of asking it to complete, so a catalog that stopped processing workflow tasks no longer fails every deploy that follows it.
  - Increased the catalog workflow task timeout to 30s, enough for a cold worker bundle to activate.
  - Added two retries when publishing the catalog before failing the worker.
  - Added a startup gate so a worker never starts unless its catalog matches its own source code.
  - Changed the worker to always exit explicitly: `0` for a signal shutdown, `1` for a startup failure, a lost connection, an uncaught error, or a worker that failed to stop. A drain the worker had to abandon is not a failure - it is the bound working as intended - so it exits `0` and records a `Stopping Worker error` warning carrying the `GracefulShutdownPeriodExpiredError`.
  - Added graceful draining for uncaught exceptions and unhandled rejections, with a force quit if the drain stalls.
  - Fixed kill signals during startup killing the process abruptly, since the handler was only installed once the worker was built.
  - Added defaults for `TEMPORAL_SHUTDOWN_GRACE_TIME` (`15s`) and `TEMPORAL_SHUTDOWN_FORCE_TIME` (`20s`), so a wedged drain now ends under the worker's own control instead of waiting for the platform to `SIGKILL` it. Both were previously unset, which left the drain unbounded and meant the hook flush was never reached on a deploy that caught in-flight work. Raise them together with your platform's shutdown delay if your activities need longer.
  - Added `OUTPUT_HOOK_FLUSH_TIMEOUT_MS` (`5000`) for the hook flush allowance, previously hardcoded at `30000`. The flush runs after the drain, so force time plus flush timeout is the worst-case shutdown and has to fit your platform's window: the defaults total 25s against the 30s most platforms allow. At the old 30s the flush could not complete on a default window.

## 0.12.0

### Minor Changes

- da26845: Moved LLM-specific trace attributes out of `@outputai/core`. Removed `Attribute.LLMUsage` and `Attribute.Usage`, and exposed the generic `Attribute.BaseAttribute` used by package-owned attributes. Import `LLMGenerationUsage`, `LLMGenerationCost`, and the deprecated legacy `LLMUsageEvent` from `@outputai/llm`.

## 0.11.0

### Minor Changes

- 46d9d66: - Removed workflow and activity wrappers, so both return their original output;
  - Moved trace information to the root workflow's `memo`, in a new format:
    ```json
    {
      "trace": {
        "local": "...",
        "remote": "..."
      }
    }
    ```
  - Removed `aggregations` from activity lifecycle and error hook payloads.
  - Added `TransparentFatalError`, a non-retryable wrapper that surfaces its cause as the original error in logs, traces, hooks and workflow results.
  - Refactored workflow and activity error handling:
    - Workflow
      - `ContinueAsNew`, throw;
      - Cancellation, throw;
      - `FatalError`/`ValidationError`, create an `ApplicationFailure` and serialize the original error in `.details[0].error`;
      - `TemporalFailure`, throw;
      - Other errors, throw;
    - Activity
      - `CompleteAsyncError`, throw;
      - `TemporalFailure`, throw;
      - Other errors, create an `ApplicationFailure`, serialize the original error in `.details[0].error`, and determine whether it is non-retryable from the error class name and `activityInfo.retryPolicy.nonRetryableErrorTypes`;
  - `ValidationError` now extends from `FatalError`.
  - `FatalError` is now always handled as non retryable, user configurable `activityOptions.retry.nonRetryableErrorTypes` will not overwrite it anymore.
  - Forwarded Temporal SDK and native Core logs through Output's logger for consistent production/development formatting, omitted redundant failure logs (workflow/activity failures), and added `OUTPUT_TEMPORAL_LOG_LEVEL` to configure verbosity;
  - Refactored workflow and activity error logs:
    - Workflow
      - `ContinueAsNew`, log a successful workflow end instead of an error;
      - Cancellation, log the serialized error chain without `stack` or Temporal's internal `.failure`;
      - `FatalError`/`ValidationError`, log the serialized original error without `stack`;
      - `TemporalFailure`, log the serialized Temporal error chain without `stack` or `.failure`;
      - Other errors, do not log because Temporal retries the Workflow Task;
    - Activity
      - `CompleteAsyncError`, do not log an error and close the trace node as an asynchronous handoff;
      - `TemporalFailure`, log the serialized error without `stack`;
      - Other errors, log the serialized original error without `stack` before converting it to an `ApplicationFailure`.
- eaf62a3: ## Workflow Activity Invocation

  - Refactored workflow activity invocation so steps, evaluators, and shared activities use the same runtime dispatcher
    instead of `this`-based handler dispatch.

    Workflow handlers no longer need to be rewritten from arrow functions into regular functions for activity dispatch,
    reducing AST rewrite complexity during worker startup and making bundling more predictable.

  - Step and evaluator calls can now be placed in helper functions and imported helper modules used by a workflow.
    Helpers no longer need to pass a workflow-bound `this` value through their call chain.

  ## Child Workflow Activity Options

  - A child workflow's definition-level `options.activityOptions` now override activity options inherited from its parent. Invocation-level `activityOptions` still override both, and a step or evaluator's own `options.activityOptions` remain the most specific.

  - If a parent must override a child's retry or timeout configuration, pass `activityOptions` explicitly when invoking the child workflow.

  ## Shared Activity Namespaces

  - Removed the previous `"$shared"` activity namespace by registering shared activities into each workflow namespace. This means workflows can call local and shared activities through the same activity resolution path.

  - Shared activity types now use `"<workflow-name>#<activity-name>"` instead of `"$shared#<activity-name>"`.

  - Added validation that prevents workflow-scoped activities from using the same activity name as a shared activity. If a workflow defines an activity with the same name as a shared activity, worker startup now fails validation instead of allowing ambiguous activity resolution.

  ## Workflow Code Validation

  - Added fail-fast validation for default exports and `export *` declarations in steps/evaluators files. Steps and evaluators already needed to be exposed through named exports for workflow rewriting. The worker now reports these unsupported forms directly during startup.

    ```js
    // valid
    export const foo = step({ name: "foo" });

    // invalid
    export default step({ name: "foo" });
    export * from "./other_steps.js";
    ```

  - Added fail-fast validation for unsupported steps/evaluators import shapes. Imports from steps/evaluators files already needed to use named imports or destructured requires for workflow rewriting.

    The worker now fails fast with a validation error for unsupported import shapes like default imports, namespace imports, or non-destructured requires.

    ```js
    // valid
    import { foo } from "./steps.js";
    const { bar } = require("./evaluators.js");

    // invalid
    import foo from "./steps.js";
    import * as steps from "./steps.js";
    const steps = require("./steps.js");
    ```

  - Added validation that activity calls must happen inside functions.
    Calling a step or evaluator at module top level now fails validation.

    ```js
    import { foo } from "./steps.js";

    // invalid
    foo();
    ```

- af37678: ## Global proxy

  - Removed Core worker’s automatic global Undici proxy setup. Starting a worker no longer calls `setGlobalDispatcher()` when proxy environment variables are detected. `@outputai/http` and `@outputai/llm` continue configuring their own proxy-aware dispatchers.
    - This affects direct and third-party Fetch/Undici calls that relied on Core’s global dispatcher; calls through @outputai/http or @outputai/llm retain proxy support.

- cbef793: - `workflow()`, `step()`, and `evaluator()` now pass the value returned by the Zod `inputSchema` parser to their handler. Workflows and steps also return the value produced by their `outputSchema` parser. Zod transforms, coercions, defaults, and object-key stripping therefore affect the values handled and returned by these components instead of only validating them.
- d815a8e: - Added `emit()` to `/hooks` entrypoint to emit custom events. Emitted events can be listened using `on()` and will have their payload wrapped in an envelope:
  ```js
  {
    eventId: string,
    eventDate: number,
    outputActivityKind?: string,
    workflowDetails?: {},
    activityInfo?: {},
    payload: <original emitted payload>
  }
  ```
  Events emitted outside an activity context omit `outputActivityKind`, `workflowDetails`, and `activityInfo`.
  - Added the same wrapping envelope to all other events listened to with `on()`: `http:request`, `cost:llm:request`, `cost:http:request`;
  - Added internal activity events to activity lifecycle: `onActivityStart`, `onActivityEnd`, `onActivityError`;
  - Updated internal triggers so `onError()` no longer receives errors from the internal `$catalog` workflow.

### Patch Changes

- a5da6b5: - Workflow errors passed to `onWorkflowError` and workflow-sourced `onError` are rehydrated to `Error` instances after crossing the Temporal sandbox (preserving `name`, `message`, `cause`, and other enumerable properties).
- 3d1f9bd: Added `hasErrorType()` workflow tool. It allows detecting if an error has a given Error class in its error chain, either in `.name`, `.type` or `instanceof`. It can be used to test typed errors thrown from activities.
- 2caa4a1: - Upgraded Temporal (`temporalio/*`) libs from v1.17.0 to v1.20.3
  - Upgraded `undici` from v8.5.0 to v8.9.0
- be4ec7f: Added a mechanism to await for all hook callbacks to complete before shutting down the worker. Max awaiting period is 30s.
- 47f491f: - Added `@outputai/core/temporal` for worker-side Temporal access that shares the running worker's connection and namespace;
  - Added `createTemporalClient()`, which returns a Temporal `Client` for operations on any workflow; do not close `client.connection` — the worker owns it;
  - Added `getCurrentWorkflowHandle()`, which returns a handle pinned to the invoking workflow's `workflowId` + `runId` (Temporal Activities only);
  - Both helpers throw a non-retryable `FatalError` outside the worker runtime (and outside an activity context for `getCurrentWorkflowHandle()`); never import `@outputai/core/temporal` from `workflow.ts`.

## 0.10.0

### Minor Changes

- c318502: ## Trace Changes

  - Internal Activity `getTraceDestinations` is no longer invoked when workflow has `disableTrace: true` configuration.
  - Workflow trace destinations now omit unavailable destinations instead of returning them as `null`:
    _Before:_
    ```json
    {
      "output": "foo",
      "trace": {
        "destinations": {
          "local": null,
          "remote": null
        }
      }
    }
    ```
    _After:_
    ```json
    {
      "output": "foo",
      "trace": {
        "destinations": {}
      }
    }
    ```
  - Internal activities like `getTraceDestinations` and `sendHttpRequest` are no longer omitted in the trace files.

  ## HTTP helper header changes

  - Both `sendHttpRequest` and `sendPostRequestAndAwaitWebhook` can now interpolate environment variable values in header values:
    ```js
    sendHttpRequest({
      url,
      headers: {
        Authorization: "Bearer $TOKEN",
      },
    });
    ```
    When executing this request, `$TOKEN` will be replaced by the value of `process.env.TOKEN`.

  ## sendHttpRequest output changes

  - The response of `sendHttpRequest` no longer includes body or headers by default. Use the `responseOptions` argument to configure this:
    ```js
    sendHttpRequest({
      url,
      responseOptions: {
        includeHeaders: true,
        includeBody: true,
      },
    });
    ```
  - Response headers included via `responseOptions.includeHeaders` are redacted by header name. This covers common sensitive header names such as authorization, token, secret, password, cookie, and key, but it is a best-effort heuristic.

- 105840b: Removing support for non-wrapped activity results and legacy child workflow executions (pre v0.8.0). Workflow executions from those versions can no longer be replayed.

### Patch Changes

- 62d9754: Add support to Temporal worker tuner options. This can be set using a new environment variable `TEMPORAL_WORKER_TUNER` that accepts a JSON value.

## 0.9.2

### Patch Changes

- 9d7a870: Pinning v24.15.0 as the minimal supported Node version
- 52c7f0a: Improving catalog startup performance by storing and reading hash from memo. Storing workflow names in memo.

## 0.9.1

### Patch Changes

- 0964a83: - Disabled HTTP/2 (`allowH2: false`) in the global fetch dispatcher configured by `setGlobalDispatcher` when proxy env vars are detected;
  - Disabled HTTP/2 (`allowH2: false`) in the webhook functions `sendHttpRequest` and `sendPostRequestAndAwaitWebhook` by using a dispatcher (`EnvHttpProxyAgent`).

## 0.9.0

### Patch Changes

- ec4c07d: Added activity lifecycle hooks: `onActivityStart`, `onActivityEnd`, `onActivityError`.

  Payload:

  ```ts
  {
    eventId: string,
    eventDate: number,
    workflowDetails: object, // Serialized and simplified Temporal's workflowInfo() return
    activityInfo: object, // Temporal's activityInfo() return
    outputActivityKind: string, // Kind of activity: step, evaluator, etc
    aggregations: object // Total cost, http calls and tokens used in the activity (only present in End/Error events)
  }
  ```

- 4b5c049: Updating libraries to fix vulnerabilities
- ad732b1: Added a new `Logger` export for structured logging from both workflows and steps. Logs use the same `message` plus `metadata` shape as the internal worker logger and are routed through the worker's Winston logger.

  All log messages are enriched with execution metadata:

  - Workflow logs include `workflowType`, `workflowId`, and `runId`.
  - Step logs include the same workflow fields, plus `activityType` and `activityId`.

  ```ts
  import { Logger } from "@outputai/core";

  Logger.info("I am a log", { extraInfo: "none" }); // workflows inside workflow and steps
  ```

  Supported levels are:

  - error
  - warn
  - info
  - http
  - verbose
  - debug
  - silly

  The default displayed level is debug in development and info in production. Override it with `OUTPUT_LOG_LEVEL` env var. This setting also affects internal worker logs.

- 42a0ddf: Including /dist when calculating catalog hash to define if catalog workflow needs restart. Excluding /temp.

## 0.8.1

### Patch Changes

- aa8ed5e: - Updating connection monitor strategy to ping workflowService instead of healthService.
  - Adding new env vars to configure Temporal worker shutdownForceTime and shutdownGraceTime:
    - TEMPORAL_SHUTDOWN_FORCE_TIME
    - TEMPORAL_SHUTDOWN_GRACE_TIME

## 0.8.0

### Minor Changes

- 5485680: - Removed workflow-level usage aggregation from `@outputai/core`; workflows no longer collect activity attributes into final `aggregations` totals or expose those totals in workflow run results.
  - Reworked workflow-to-workflow invocation so direct workflow calls made from workflow code now consistently execute as Temporal child workflows, including calls made through helper functions outside the parent workflow handler.
  - Removed workflow call rewriting from the workflow webpack loader while preserving activity, step, and evaluator call rewriting.
  - Renamed workflow invocation configuration types from `WorkflowInvocationConfiguration` to `WorkflowInvocationOptions`.
  - Updated workflow invocation options so activity overrides are passed as top-level `activityOptions` instead of the previous `options` property.
  - Refactored workflow validation internals around centralized schemas and explicit validator classes for workflows, steps, and evaluators.
  - Hardened Zod schema detection for multi-package or multi-realm Zod v4 environments.

### Patch Changes

- 5485680: improve worker startup time by only calculating workflow sources
- 0e958f3: Added Temporal connection monitoring. When connection is lost, graceful shuts down the worker.
- 5485680: Fixed missing eventDate fields on hook types.
- 5485680: Add an opt-in `output-worker --check` workflow bundle check that reproduces the worker's webpack bundling without a Temporal server, catching bad workflow imports — e.g. a transitive `node:` built-in — before they crash-loop the worker at startup. `tsc` cannot detect these; only the Temporal bundle can.

  - `output-worker --check` bundles workflows via the same `bundleWorkflowCode` path `Worker.create` uses, exits non-zero with the offending module named, and needs no Temporal connection or worker env.
  - Scaffolded projects gain an opt-in `output:worker:check` script plus README/CI guidance (not wired into any build).

## 0.7.0

### Minor Changes

- 383b24b: ## Workflow hooks
  Updated `onWorkflowStart()`, `onWorkflowEnd()`, `onWorkflowError()` hooks payload:

  ```js
  { eventId, eventDate, workflowDetails, error? }
  ```

  Where `eventDate` is the event timestamp in milliseconds.

  Where `workflowDetails` is an abstraction over [Temporal's `workflowInfo()`](https://typescript.temporal.io/api/interfaces/workflow.WorkflowInfo):

  ```ts
  {
    attempt: number,
    continuedFromExecutionRunId?: string | undefined,
    firstExecutionRunId: string,
    parent?: {
      runId: string,
      workflowId: string,
      namespace: string
    } | undefined,
    root?: {
      runId: string,
      workflowId: string
    } | undefined,
    runId: string,
    runStartTime: number, // epoch
    startTime: number, // epoch
    workflowId: string,
    workflowType: string
  }
  ```

  ## Error hook

  Updated `onError()` hooks payload. The fields change according to the `source`:

  ### Source is "workflow"

  ```js
  {
    eventId, eventDate, source, workflowDetails, error;
  }
  ```

  Where `workflowDetails` is the same as in workflow hooks.

  ### Source is "activity"

  ```js
  {
    eventId,
      eventDate,
      source,
      workflowDetails,
      activityInfo,
      outputActivityKind,
      error;
  }
  ```

  Where `activityInfo` is Temporal's `activityInfo()` [function return](https://typescript.temporal.io/api/interfaces/activity.Info).

  And `outputActivityKind` is the framework flavor of the Temporal Activity: `step`, `evaluator` or `internal_step`.

  ### Source is "runtime"

  ```js
  {
    eventId, eventDate, source, error;
  }
  ```

  ## "on()" hook

  Updated `on()` hooks with better typing and a new envelope.

  ### Envelope

  All events have these fields:

  - `eventId`
  - `eventDate`
  - `workflowDetails`: Same from other hooks
  - `activityInfo`: From Temporal
  - `outputActivityKind`

  ### Typing

  Besides the envelope fields, each event also has its own fields, their types are specified by the event emitter:

  - `on<HttpRequestEvent>( 'http:request', handler )` from `@outputai/http`;
  - `on<HttpRequestCostEvent>( 'cost:http:request', handler )` from `@outputai/http`;
  - `on<LLMUsageEvent>( 'cost:llm:request', handler )` from `@outputai/llm`

  ## Execution Context

  Updated `getExecutionContext()` from `core/sdk_activity_integration` to return:

  ```js
  {
    activityInfo, workflowFilename;
  }
  ```

  ## Trace File

  Updated trace workflow node ids to use Temporal `runId`, instead of `workflowId`. This helps to create trees when child workflows "continued as new".

### Patch Changes

- 1f47248: Added worker telemetry logs: print Temporal worker status and node memory every X ms, configured by `OUTPUT_WORKER_TELEMETRY_INTERVAL_MS` env var. Default `0` - off.

  Message examples:

  ### Dev

  ```
  [info] Telemetry: Worker { status: { runState: "RUNNING", numHeartbeatingActivities: 0, workflowPollerState: "POLLING", activityPollerState: "POLLING", hasOutstandingWorkflowPoll: true, hasOutstandingActivityPoll: true, numCachedWorkflows: 1, numInFlightWorkflowActivations: 0, numInFlightActivities: 0, numInFlightNonLocalActivities: 0, numInFlightLocalActivities: 0 }, memory: { availableMemory: 7500000000, constrainedMemory: 20000000000000000000, memoryUsage: { rss: 582348800, heapTotal: 400000000, heapUsed: 200000000, external: 800000000, arrayBuffers: 300000000 } } }
  ```

  ### Prod

  ```json
  {
    "environment": "production",
    "level": "info",
    "memory": {
      "availableMemory": 7500000000,
      "constrainedMemory": 20000000000000000000,
      "memoryUsage": {
        "arrayBuffers": 1445268,
        "external": 800000000,
        "heapTotal": 400000000,
        "heapUsed": 200000000,
        "rss": 300000000
      }
    },
    "message": "Worker",
    "namespace": "Telemetry",
    "service": "output-worker",
    "status": {
      "activityPollerState": "POLLING",
      "hasOutstandingActivityPoll": true,
      "hasOutstandingWorkflowPoll": true,
      "numCachedWorkflows": 1,
      "numHeartbeatingActivities": 0,
      "numInFlightActivities": 0,
      "numInFlightLocalActivities": 0,
      "numInFlightNonLocalActivities": 0,
      "numInFlightWorkflowActivations": 0,
      "runState": "RUNNING",
      "workflowPollerState": "POLLING"
    },
    "timestamp": "2026-06-02T21:54:29.261+00:00"
  }
  ```

- 0d08ff5: Improve trace error serialization to preserve nested error causes. Error entries in trace files now include the error `name`, `message`, `stack`, and recursively serialized `cause` values up to 10 levels deep, including JSON-safe non-Error causes where present.

  ```js
  {
    name: "from error.constructor.name",
    message: "from error.message",
    stack: "from error.stack",
    cause: { // from .cause
      name: "from error.constructor.name",
      message: "from error.message",
      stack: "from error.stack",
      cause: {
        ... // up to 10 levels
      }
    }
  }
  ```

## 0.6.0

### Minor Changes

- 69060d7: - Removed property `.attributes` from workflow result wrapper object: Workflows will no longer accumulate or expose attributes;
  - Added `__output_workflow_wrapper_version=1` field on workflow wrapper object to better version it;
  - Removed Signals-based communication between Activities and Workflows to share individual attributes:
    - Each activity now aggregates all attributes of the events that happened within it. This is returned in a new wrapper around the activity:
    ```js
    {
      __output_activity_wrapper_version: 1, // internal flag to indicate this wrapper's version
      output: ..., // the raw output from the activity
      aggregations: {  // aggregation object with total llm/http usage and cost from all requests of this activity
        cost: {
          total: 1 // total cost from all http and llm requests
        },
        tokens: { // breakdown of all llm tokens used
          total: 10,
          input: 3,
          cached_input: 1,
          output: 4,
          reasoning: 2
        },
        httpRequests: { // total number of http calls made
          total: 3
        }
      }
    }
    ```
    - Workflows now read these aggregations and merge them to create the final `.aggregations` object returned in its result, which is unchanged;
    - When Activities fail, a fallback Signal is sent with the aggregations so workflows can still compute them, avoiding data loss.

### Patch Changes

- bdf47aa: Rewriting the catalog workflow startup logic to better handle multiple instances of the worker and avoiding restarting the workflow unnecessarily.

## 0.5.2

### Patch Changes

- 17d8711: Every payload emitted through the framework's `messageBus` now carries a UUID v4 `eventId` — stamped at the bus layer, so events emitted via `emitEvent` _and_ lifecycle hook payloads (`onWorkflowStart`, `onWorkflowEnd`, `onWorkflowError`, `onError`) both receive it. Consumers can rely on `eventId` as a stable per-emit idempotency key — e.g., for webhook retry handling, ClickHouse `ReplacingMergeTree` dedup, audit logs. The previously emitted `requestId` is not safe for this purpose because `cost:http:request` and `http:request` for the same fetch share a `requestId`.

  Callers may pre-set `eventId` on the payload to override the generated one (intended for deterministic retry scenarios). Additive — existing consumers ignoring the field continue to work.

- cc8a372: Attribute signal emission is now opt-in via `OUTPUT_ENABLE_ATTRIBUTE_SIGNAL_EMISSION=true`. Each LLM call and HTTP request previously fired a Temporal signal back to the workflow, bloating workflow history on runs with many calls. With emission off (the new default), workflow results still expose `attributes` and `aggregations` keys but they are empty/zeroed, and the `cost:llm:request` / `cost:http:request` hooks do not fire. Set the env var on the worker process to opt back in.

  The CLI's dev docker-compose forwards the flag from the host shell, so `OUTPUT_ENABLE_ATTRIBUTE_SIGNAL_EMISSION=true output dev` opts in without editing compose.

## 0.5.1

### Patch Changes

- 93f660c: Fix worker activity Temporal client to use the configured namespace when signaling workflows. This resolves unauthorized signal errors in Temporal Cloud production namespaces.
- 8e45051: Improve reliability of workflow usage and cost metadata collection. Transient Temporal signal failures while recording activity attributes are now handled gracefully, reducing the chance of worker interruptions during workflow runs.

## 0.5.0

### Minor Changes

- 43c9293: Workflow runs now return durable usage and cost metadata alongside the workflow output. Each completed or failed run can include raw `attributes` plus convenient `aggregations` for total cost, token usage, and HTTP request counts.

  For example, API and CLI JSON results can now include:

  ```json
  {
    "attributes": [
      {
        "type": "llm:usage",
        "modelId": "gpt-4o",
        "total": 0.00122,
        "tokensUsed": 226
      },
      {
        "type": "http:request:cost",
        "url": "https://api.vendor.com/search",
        "total": 0.42
      }
    ],
    "aggregations": {
      "cost": { "total": 0.42122 },
      "tokens": { "total": 226 },
      "httpRequests": { "total": 1 }
    }
  }
  ```

  Cost events now emit the same attribute-shaped payloads used in workflow results, making hook handlers and saved run metadata easier to reconcile. This also updates `@outputai/http` request cost tracking and `@outputai/llm` response cost data to use the new attribute format.

  Learn more in the [workflow result docs](https://docs.output.ai/api), [CLI result format](https://docs.output.ai/packages/cli#workflow-result-json-format), [cost events guide](https://docs.output.ai/costs/cost-events), and [v0.4.0 to v0.5.0 migration guide](https://docs.output.ai/migrations/v0.4.0-to-v0.5.0).

- d43aa3d: Added `runId` to the workflow context and the workflow-lifecycle hook payloads. `context.info.runId` exposes the Temporal run id for the current execution attempt; `onWorkflowStart`, `onWorkflowEnd`, and `onWorkflowError` payloads now include `runId` alongside `id` (workflow id). `executionContext` also carries `runId`, so any consumer subscribed via `on(...)` to an `emitEvent`-emitted event (e.g., `cost:llm:request`) receives `runId` automatically. Additive — existing consumers ignoring the field continue to work.

### Patch Changes

- ae3ab85: Stream trace JSON when writing local files and uploading to S3, avoiding Node.js string length limits for large trace outputs.

## 0.4.0

### Minor Changes

- 7ccc4fe: Add support for discovering and running workflows from installed npm packages.

  Rename the Output.ai settings property in `package.json` from `output` to `outputai`.

### Patch Changes

- 33928d3: - Fix TypeScript declaration emit for exported workflows that use Zod schemas.
  - Allow TypeScript to generate `.d.ts` files for these workflows without non-portable Zod references.
  - Treat Zod as a peer dependency and avoid leaking schema-specific workflow context types through the invocation config.
- b4a190e: Fixed workflows having the status 'failed' when cancelled via the API/UI. Now they are correctly marked as 'cancelled'.

## 0.3.2

## 0.3.1

## 0.3.0

### Minor Changes

- 899ddaf: - Added new hook functions `onWorkflowStart`, `onWorkflowEnd`, `onWorkflowError`:
  - `onWorkflowStart()`: Triggers when a workflow starts, receives the run id and workflow name;
  - `onWorkflowEnd()`: Triggers when a workflow ends (no error), receives the run id, workflow name and duration (elapsed time);
  - `onWorkflowError()`: Triggers when a workflow throws an error, receives the run id, workflow name, duration and error thrown;
  - Important: These three hooks are not triggered by the internal "$catalog" workflow lifecycle;
  - Renamed `onBeforeStart()` hook to `onBeforeWorkerStart()`;
  - Fixed possible issue where a broken handler attached to `onBeforeStart()` could interrupt the worker process;
  - Added `activityId` and `workflowId` to `onError()` hook handler payload when source is `'activity'`;
  - Added `workflowId` to `onError()` hook handler payload when source is `'workflow'`.

### Patch Changes

- 2809e50: Optimizing local trace to use less memory and avoid "RangeError: Invalid string length"
- b87b58f: ## Dependencies updates

  ### Vulnerabilities fixed:

  - uuid: Missing buffer bounds check in v3/v5/v6 when buf: (bump to `>=14.0.0`)
  - postcss: PostCSS has XSS via Unescaped </style> in its CSS Stringify Output (bump to `>=8.5.10`)
  - @anthropic-ai/sdk: Claude SDK for TypeScript has Insecure Default File Permissions in Local Filesystem Memory Tool (bump to `>=0.91.1`)

  ### Root package.json updates

  - @changesets/cli: `2.30.0` -> `2.31.0`
  - eslint: `10.2.0` -> `10.2.1`
  - mintlify: `4.2.520` -> `4.2.536`
  - typescript-eslint: `8.58.2` -> `8.59.1`
  - vitest: `4.1.4` -> `4.1.5`

  ### pnpm-workspace.yaml (catalog) updates

  - @aws-sdk/client-s3: `3.1031.0` -> `3.1038.0`

  ### sdk/cli/package.json updates

  - @inquirer/prompts: `8.4.1` -> `8.4.2`
  - @oclif/core: `4.10.5` -> `4.10.6`
  - @oclif/plugin-help: `6.2.44` -> `6.2.45`
  - undici: `8.0.2` -> `catalog:`
  - orval: `8.8.0` -> `8.9.0`

  ### sdk/llm/package.json updates

  - @ai-sdk/amazon-bedrock: `4.0.95` -> `4.0.96`
  - liquidjs: `10.25.5` -> `10.25.7`

- 756d32d: Updating Temporal libraries from `v1.15.0` to `v1.17.0`:
  - @temporalio/activity;
  - @temporalio/client;
  - @temporalio/common;
  - @temporalio/proto (dev dependency for tests);
  - @temporalio/worker;
  - @temporalio/workflow
- 0cbee89: Add HTTP and gRPC proxy support for sandbox environments via HTTPS_PROXY and TEMPORAL_GRPC_PROXY env vars
- 23c3ed0: Adding trace event attributes and adding method `addRequestCost` to attach cost related info to an HTTP call made with the http module

## 0.2.0

### Patch Changes

- f13723b: Updating dependencies:

  - @oclif/plugin-help
  - dotenv
  - json-schema-library
  - react
  - redis
  - undici
  - @noble/ciphers
  - @ai-sdk/amazon-bedrock
  - @ai-sdk/anthropic
  - @ai-sdk/azure
  - @ai-sdk/google-vertex
  - @ai-sdk/openai
  - @ai-sdk/perplexity
  - ai
  - liquidjs

  Adding version overrides to fix vulnerabilities:

  - vite@>=7.1.0 <=7.3.1: `>=7.3.2`
  - hono@<4.12.12: `>=4.12.12`
  - hono@>=4.0.0 <=4.12.11: `>=4.12.12`
  - @hono/node-server@<1.19.13: `>=1.19.13`
  - follow-redirects@<=1.15.11: `>=1.16.0`
  - hono@<4.12.14: `>=4.12.14`
  - axios@>=1.0.0 <1.15.0: `>=1.15.0`
  - protobufjs@<7.5.5: `>=7.5.5`

- ac8c0f7: Bumping dependency versions

## 0.1.12

### Patch Changes

- 76bcede: Add `agent()` and `skill()` abstractions to `@outputai/llm` for composing reusable LLM agents with structured output and a lazy-loaded skills system. Add `findContentDir()` to `@outputai/core` and fix skill path resolution to be relative to the prompt file rather than the calling module. Add `output-copy-assets` bin to `@outputai/core` to centralise worker asset copying.
- 3ed2168: Add support for Workflow alias names

## 0.1.11

## 0.1.10

### Patch Changes

- 41ecc1b: Updating dependencies to latest and overriding version to fix vulnerabilities

## 0.1.9

## 0.1.8

## 0.1.7

### Patch Changes

- ac7fc2b: Bumping dependecies minor, patch versions

## 0.1.6

## 0.1.5

## 0.1.4

### Patch Changes

- b9b986d: Patching vulnerable dependencies

## 0.1.3

### Patch Changes

- 2547029: Add `credential:` env var convention for automatic secret resolution at worker startup.

  `core`: add `WORKER_BEFORE_START` lifecycle event and `onBeforeStart` hook.

  `credentials`: add `resolveCredentialRefs()` that resolves `credential:<dot.path>` env vars from encrypted credentials, auto-registered via `onBeforeStart` on import.

  `cli`: scaffold build script now copies `*.key` files to `dist/` alongside `*.yml.enc`.

## 0.1.2

## 0.1.1

### Patch Changes

- ec4c478: Updating dependencies with minor and patch updates.

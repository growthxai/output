---
'@outputai/core': minor
---

Added typed hooks for the SDK events in `@outputai/core/hooks`: `onHttpRequest`, `onHttpCost` and `onLLMMetering`. They receive the same envelope and payload as the matching `on()` events, typed, so handlers need no type imports. See [Hooks](https://docs.output.ai/packages/core#hooks).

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

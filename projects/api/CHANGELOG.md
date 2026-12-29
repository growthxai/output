# output-api

## 0.19.1

### Patch Changes

- 9630d5a: Upgraded the API Docker image from Node.js 24.15.0 to 24.24.0, which includes the fix for CVE-2026-111497 in the Brotli decoder.

## 0.19.0

### Minor Changes

- f08e505: Deprecated the `GET /workflow/:id/trace-log` and `GET /workflow/:id/runs/:rid/trace-log` endpoints. Responses now include `Deprecation`, `Sunset` (2027-01-01), and a `Link` to the OpenTelemetry docs. Migrate before that date; the endpoints will be removed afterward.

  Deprecated the `GET /workflow/:id/history`, `GET /workflow/:id/runs/:rid/history`, `GET /workflow/:id/history/stream`, and `GET /workflow/:id/runs/:rid/history/stream` endpoints. Responses now include `Deprecation`, `Sunset` (2027-02-01), and a `Link` to the Temporal TypeScript SDK history docs. Migrate before that date; the endpoints will be removed afterward.

### Patch Changes

- caf080d: Removed the `activities` key from each workflow in the workflow catalog. It was always an empty array, and `GET /workflow/catalog` and `GET /workflow/catalog/{id}` no longer return it.

  Changed the workflow catalog to list workflows sorted by name.

  Updated the API reference for the catalog endpoints to document the catalog's `workflowNames`, which maps each workflow name and alias to the workflow it resolves to.

## 0.18.1

## 0.18.0

## 0.17.0

### Minor Changes

- 54cf419: Added a 256 MB limit to the trace log endpoints, with a signed download URL for bigger files. `GET /workflow/:id/trace-log` and `GET /workflow/:id/runs/:rid/trace-log` check the S3 object size first and never read a trace over 256 MB. They answer `413` with a time-limited `downloadUrl` and `expiresAt` in the body, and `size` and `maxSize` in the body and in the `X-Trace-Size` and `X-Trace-Max-Size` headers. This replaces the `Cannot create a string longer than 0x1fffffe8 characters` failure on very large remote traces. `workflow cost`, `workflow debug`, `workflow dataset generate` and the dev UI steps view now report `Trace file is too big for this feature. Max size 256 MB, file size ...` for these traces.

## 0.16.0

### Patch Changes

- 17f6c8d: Removed the duplicated cause from step and workflow failures. The `ApplicationFailure` cause is now the error's own `.cause` instead of the error itself, so its message and stack are no longer encoded twice. As a result, wherever a failure's cause chain is exposed, such as API error responses, traces and logs, it is now one redundant level shorter.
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

- 46e7530: Added support for Temporal search attributes on workflow runs:

  - Added an optional `searchAttributes` map to `/workflow/run` and `/workflow/start`. Unregistered attributes or mistyped values return 400 and the workflow is not started.
  - Added a `--search-attributes` flag to `output workflow run` and `output workflow start`.
  - Added `workflowDetails.searchAttributes` to hook payloads, with `Datetime` values as ISO strings.
  - Updated child workflows to inherit their parent's search attributes, excluding Temporal system attributes.

### Patch Changes

- 52b51ac: ## Dependencies updates

  ### API runtime

  - @grpc/grpc-js: `1.14.4` -> `1.14.5`, reached through `@temporalio/client`
  - proxy-addr: `2.0.7` -> `2.0.8`, reached through `express`

## 0.14.0

## 0.13.0

### Patch Changes

- 806ba4c: ## Dependencies updates

  ### Published dependency ranges

  - js-yaml: `4.3.1` -> `4.3.2` (catalog), shipped by `@outputai/cli` and `@outputai/credentials`

  ### API runtime

  - qs: `6.15.2` -> `6.16.0`, reached through `express`, which also moves `side-channel` from `1.1.0` to `1.1.1`

## 0.12.0

## 0.11.0

### Minor Changes

- 46d9d66: - Added support for new workflow results without wrappers and with trace information in `memo`;
  - Added support for the new structured error format, including error details;
  - Added the new workflow result format V2 while preserving support for legacy results:
    ```json
    {
      "v": "2",
      "workflowId": "xxx",
      "runId": "xxx",
      "status": "failed",
      "input": null,
      "output": null,
      "trace": {
        "local": "...",
        "remote": "..."
      },
      "error": {
        "name": "TypeError",
        "message": "fetch failed",
        "cause": {
          "name": "Error",
          "message": "getaddrinfo ENOTFOUND coolbeans.sofax",
          "errno": -3008,
          "code": "ENOTFOUND",
          "syscall": "getaddrinfo",
          "hostname": "coolbeans.sofax"
        }
      }
    }
    ```
- 64a9df7: Add workflow monitor command, update workflow history API to be resumable
- b7b2fbe: Removed morgan library, refactored logs to include more information in the message, and renamed the request-log field from `status` to `statusCode`.

### Patch Changes

- bf95a6f: Updated `nanoid` from `5.1.9` to `5.1.16`
- 2caa4a1: Upgraded Temporal (`temporalio/*`) libs from v1.17.0 to v1.20.3

## 0.10.0

### Minor Changes

- c318502: Workflow result endpoints no longer include unavailable trace destinations instead of returning them as `null`.
  This affects:

  - `POST /workflow/run`
  - `GET /workflow/{id}/result`
  - `GET /workflow/{id}/runs/{rid}/result`

  _Before:_

  ```json
  {
    ...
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
    ...
    "trace": {
      "destinations": {}
    }
  }
  ```

- 14a0cfc: Add API endpoint and CLI command to get input from a workflow run

## 0.9.2

### Patch Changes

- 9d7a870: Pinning v24.15.0 as the minimal supported Node version
- 52c7f0a: Improving start/run workflows performance by not querying an workflow to validate `workflowName` argument.

## 0.9.1

## 0.9.0

### Minor Changes

- aaa08cc: Add new endpoint for workflow history with server side events

### Patch Changes

- 4b5c049: Updating libraries to fix vulnerabilities

## 0.8.1

### Patch Changes

- aa8ed5e: Updating connection monitor strategy to ping workflowService instead of healthService.

## 0.8.0

### Minor Changes

- 5485680: - Updated workflow result API responses to return workflow output and trace metadata without workflow-level `aggregations`.
  - Regenerated CLI API types to match the workflow result response shape.

### Patch Changes

- 5485680: `getWorkflowResult` now fetches only the first history event (`WorkflowExecutionStarted`) to extract the workflow input, instead of paging through the full event history. Makes input extraction on the result endpoints (`/workflow/:id/result` and `/workflow/:id/runs/:rid/result`) O(1) regardless of history size.
- 0e958f3: Added new `/ready` endpoint to report if API is ready to answer to requests.

  Added Temporal connection monitoring. When unhealthy, `/ready` return 503; if lost the API shuts down.

- 5485680: Expose structured workflow failure details (`failure` object with `message`, `type`, `retryable`, and a sanitized `cause` chain) in `/workflow/run` and `/workflow/:id/result` responses, alongside the existing `error` string. Also log Temporal/gRPC client errors with full nested context (cause chain, gRPC `code`/`details`, redacted metadata keys, `workflowId`/`runId`/`taskQueue`/query) while keeping client-facing HTTP responses sanitized.
- 5485680: The `continued` workflow status was renamed to `continued_as_new` in API responses.

  ## Explicit Status Fields

  | Endpoint                               | HTTP response JSON path | Generated client path         |
  | -------------------------------------- | ----------------------- | ----------------------------- |
  | `POST /workflow/run`                   | `status`                | `response.data.status`        |
  | `GET /workflow/{id}/result`            | `status`                | `response.data.status`        |
  | `GET /workflow/{id}/runs/{rid}/result` | `status`                | `response.data.status`        |
  | `GET /workflow/{id}/status`            | `status`                | `response.data.status`        |
  | `GET /workflow/{id}/runs/{rid}/status` | `status`                | `response.data.status`        |
  | `GET /workflow/runs`                   | `runs[].status`         | `response.data.runs[].status` |

  ## History Metadata Status Fields

  These endpoints also return workflow status in the history metadata object. The OpenAPI schema currently leaves this nested object unexpanded.

  | Endpoint                                | HTTP response JSON path | Generated client path           |
  | --------------------------------------- | ----------------------- | ------------------------------- |
  | `GET /workflow/{id}/history`            | `workflow.status`       | `response.data.workflow.status` |
  | `GET /workflow/{id}/runs/{rid}/history` | `workflow.status`       | `response.data.workflow.status` |

  ## Backwards support

  In the CLI, the old value is still supported.

## 0.7.0

### Patch Changes

- 34badf9: Fixing vulnerabilities by updating `qs` and `liquidjs` dependencies.

## 0.6.0

### Minor Changes

- 69060d7: Removed `.attributes` field from workflow results (both `/run` and `/results` endpoints)

## 0.5.2

### Patch Changes

- b1b1cbc: Raise gRPC's default 4 MiB message-size cap on the API server's Temporal connection so workflow result envelopes larger than 4 MiB no longer fail with `RESOURCE_EXHAUSTED`. Configurable via the new `TEMPORAL_GRPC_MAX_MESSAGE_SIZE_BYTES` env var (default 32 MiB).

## 0.5.1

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

## 0.4.0

## 0.3.2

## 0.3.1

## 0.3.0

### Minor Changes

- f1502fb: Add new workflow history endpoint

### Patch Changes

- 8836247: Use `catalog` as the public name for the routing/filtering target across the CLI and HTTP API:

  - `output workflow runs list` gains `--catalog`/`-c` (with `OUTPUT_CATALOG_ID` env fallback) and `GET /workflow/runs` accepts `?catalog=...`, scoping listed runs to a single worker's catalog/session.
  - `output workflow run` and `output workflow start` rename the routing flag to `--catalog`/`-c`. The previous `--task-queue` and `-q` are kept as deprecated aliases (oclif emits a warning when used).
  - `POST /workflow/run` and `POST /workflow/start` accept a `catalog` body field; the previous `taskQueue` field is still accepted as a deprecated alias and the API logs a deprecation warning when it is used.

  Internally the value is still a Temporal task queue — only the user-facing name changes.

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
- 7e1c76d: Fix the workflow runs pane in the CLI so the detail view reflects the highlighted run instead of always showing the latest run. `GET /workflow/runs` now includes `runId` per row, and the CLI fetches results via the pinned `GET /workflow/{id}/runs/{rid}/result` endpoint.

## 0.2.0

### Minor Changes

- d19646c: Add pinned-run routes and deprecate mutation shortcuts.

  New routes: `GET /workflow/:id/runs/:rid/{status,result,trace-log}` and `PATCH/POST /workflow/:id/runs/:rid/{stop,terminate,reset}` allow targeting a specific Temporal run by ID.

  The following routes are deprecated (sunset 2026-07-16) and should be migrated to their pinned equivalents:

  - `PATCH /workflow/:id/stop` → `PATCH /workflow/:id/runs/:rid/stop`
  - `POST /workflow/:id/terminate` → `POST /workflow/:id/runs/:rid/terminate`
  - `POST /workflow/:id/reset` → `POST /workflow/:id/runs/:rid/reset`

  Deprecated routes emit `Deprecation`, `Sunset`, and `Link` response headers on every call.

  **Additive response-shape changes (backwards-compatible):**

  - `POST /workflow/run` now includes `runId` in the response
  - `POST /workflow/start` now includes `runId` in the response
  - `PATCH /workflow/:id/stop` now returns `{ workflowId, runId }` (previously no response body)
  - `POST /workflow/:id/terminate` response now includes `runId`
  - All status, result, and trace-log responses now include `runId`

### Patch Changes

- f537949: - Fixed `/run` endpoint response to have the same format as `/result`;
  - Fixed `/status` endpoints `status` field format;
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

## 0.1.12

### Patch Changes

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

## 0.1.2

## 0.1.1

### Patch Changes

- ec4c478: Updating dependencies with minor and patch updates.

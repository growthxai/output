---
'@outputai/core': minor
---

Added opt-in OpenTelemetry export to the worker. Set `OUTPUT_OTEL_ENABLED=true` and the worker exports Temporal's workflow and step spans over OTLP/HTTP to the backend in `OTEL_EXPORTER_OTLP_ENDPOINT`, such as Jaeger, Honeycomb or Grafana Tempo. See the [OpenTelemetry guide](https://docs.output.ai/operations/opentelemetry).
- Reads the standard `OTEL_*` variables for the endpoint, headers, service name and resource attributes.
- Nests the spans you create with `@opentelemetry/api` in steps and in step hooks under the step's span.
- Exports the queued spans on shutdown, in parallel with the hook callbacks, for up to `OUTPUT_OTEL_FLUSH_TIMEOUT_MS` (5 seconds by default).

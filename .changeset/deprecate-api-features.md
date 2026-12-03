---
'output-api': minor
---

Deprecated the `GET /workflow/:id/trace-log` and `GET /workflow/:id/runs/:rid/trace-log` endpoints. Responses now include `Deprecation`, `Sunset` (2027-01-01), and a `Link` to the OpenTelemetry docs. Migrate before that date; the endpoints will be removed afterward.

Deprecated the `GET /workflow/:id/history`, `GET /workflow/:id/runs/:rid/history`, `GET /workflow/:id/history/stream`, and `GET /workflow/:id/runs/:rid/history/stream` endpoints. Responses now include `Deprecation`, `Sunset` (2027-02-01), and a `Link` to the Temporal TypeScript SDK history docs. Migrate before that date; the endpoints will be removed afterward.

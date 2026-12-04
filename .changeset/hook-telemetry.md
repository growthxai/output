---
'@outputai/core': patch
---

Added pending hook callbacks to the periodic worker telemetry log, which `OUTPUT_WORKER_TELEMETRY_INTERVAL_MS` turns on. The new `pendingHooks` field shows how many callbacks are still running and how long they have been running, so a slow hook destination shows up in the logs before it grows the worker's memory.
- Reports `count`, `averageAgeMs` and `oldestAgeMs` across all hooks. The ages are `null` when no callback is pending.
- Breaks the same values down by hook name under `perName`.

---
'@outputai/core': patch
---

- Fixed a worker that fails to start replacing the published catalog:
  - A bad workflow import now fails before connecting to Temporal.
  - Other worker startup errors, for example an invalid `TEMPORAL_MAX_*` value, now fail before publishing the catalog.
- Updated `output-worker --check` to cover more of the worker startup:
  - Prints the worker startup logs and the webpack error naming the offending module.
  - Loads the project's hook files, without triggering `onError`, so a broken hook file fails the check.
  - Validates `OUTPUT_TEMPORAL_LOG_LEVEL`, `TEMPORAL_SHUTDOWN_FORCE_TIME`, `TEMPORAL_SHUTDOWN_GRACE_TIME` and `OUTPUT_HOOK_FLUSH_TIMEOUT_MS` when set.
- Fixed Temporal's last log messages being dropped when the worker exits quickly.

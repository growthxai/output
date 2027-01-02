---
"@outputai/core": patch
---

Added a `nonRetryable` boolean to `onActivityError` and activity-sourced `onError` so hooks can tell when the failure flag or retry policy prevents another attempt.

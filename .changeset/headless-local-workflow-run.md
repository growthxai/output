---
"@outputai/cli": minor
---

Added `output workflow run --local` for one-shot execution with an isolated, headless Temporal development server. The CLI builds the project once, runs the installed worker, and returns the workflow result and a directory with build, worker, and Temporal logs.

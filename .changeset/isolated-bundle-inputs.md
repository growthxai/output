---
'@outputai/core': patch
---

- Fixed projects that share one `@outputai/core` install bundling each other's workflows and options. For example, in a monorepo or in parallel `output-worker --check` runs.
- Fixed the worker failing to bundle when `@outputai/core` is installed on a read-only file system. The worker no longer writes generated files inside the package.

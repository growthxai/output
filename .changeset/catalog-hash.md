---
'@outputai/core': patch
---

Changed when the worker restarts the catalog workflow: it now compares a hash of the published catalog and the Output version instead of a hash of the project's source files. Edits that don't change any workflow or step definition, such as a prompt or a step's implementation, no longer restart the catalog workflow, and upgrading Output does.

Removed the `folder-hash` dependency, which pulled in `minimatch@7`. A `minimatch` override to a newer major no longer breaks worker startup.

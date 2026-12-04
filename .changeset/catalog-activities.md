---
'@outputai/core': patch
'output-api': patch
---

Fixed the workflow catalog leaving out each workflow's steps and evaluators. `GET /workflow/catalog` and `GET /workflow/catalog/{id}` now list them under each workflow's `activities`, with their names, descriptions, and input and output schemas. Shared steps and evaluators are listed under every workflow.

Changed the workflow catalog to list workflows and their activities sorted by name.

Updated the API reference for the catalog endpoints to document each workflow's `activities` and the catalog's `workflowNames`, which maps each workflow name and alias to the workflow it resolves to.

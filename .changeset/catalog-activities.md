---
'@outputai/core': patch
'output-api': patch
---

Removed the `activities` key from each workflow in the workflow catalog. It was always an empty array, and `GET /workflow/catalog` and `GET /workflow/catalog/{id}` no longer return it.

Changed the workflow catalog to list workflows sorted by name.

Updated the API reference for the catalog endpoints to document the catalog's `workflowNames`, which maps each workflow name and alias to the workflow it resolves to.

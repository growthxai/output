---
"@outputai/core": minor
"@outputai/cli": minor
---

Added evaluator selection to the default eval workflow. Use `output workflow test --evaluator <name>` to select named evaluators or `--required-only` to run only required evaluators. Combine either with `--cached` to reuse existing workflow output.

Fixed workers to publish an updated catalog when workflow schemas change during an SDK upgrade, even when project source stays the same.

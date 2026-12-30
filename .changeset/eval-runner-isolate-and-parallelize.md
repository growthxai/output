---
"@outputai/core": patch
"@outputai/cli": patch
---

Fixed failed evaluator activities to report the named evaluator's error and retain sibling verdicts. Required evaluator errors fail the case, while informational errors are reported without changing the case verdict.

Changed new eval workflow runs to execute up to four evaluators concurrently per case by default. Set `config.evaluatorConcurrency` to adjust the per-case limit. Temporal histories recorded before this change retain their original execution behavior when replayed.

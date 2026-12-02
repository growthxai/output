---
"@outputai/core": patch
---

Changed the default LLM judge schemas to ask for reasoning before the verdict, score, boolean, or label. This can shift scores or verdicts from models that generate fields in schema order.

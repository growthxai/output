---
"@outputai/core": patch
---

Fixed `generateText`, `generateTextWithStreaming`, `Agent.generate` and `Agent.generateWithStreaming` returning a structured output from a response that ended at the output limit; they now throw a retryable `NoObjectGeneratedError`.

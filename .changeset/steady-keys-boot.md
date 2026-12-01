---
"@outputai/core": minor
---

Changed the worker to load and decrypt the global credentials file at startup, so a missing, wrong or malformed decryption key fails startup instead of the first credential read.
- Deploys that ship the encrypted credentials file without a valid key now crash-loop after upgrading. See the [v0.18.0 to v0.19.0 migration guide](https://docs.output.ai/migrations/v0.18.0-to-v0.19.0).

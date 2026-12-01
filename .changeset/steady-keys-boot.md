---
"@outputai/core": minor
---

Changed the worker to load, decrypt and cache the global credentials file at startup, through the same path as later reads, so when that file exists, a missing, wrong or malformed decryption key fails startup instead of the first credential read.
- Deploys that ship the encrypted credentials file without a valid key now crash-loop after upgrading. See the [v0.18.0 to v0.19.0 migration guide](https://docs.output.ai/migrations/v0.18.0-to-v0.19.0).

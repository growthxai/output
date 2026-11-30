---
'@outputai/cli': patch
---

Treat empty `TEMPORAL_*` environment variables as unset so local Temporal commands keep profile settings and do not enable TLS from a blank API key.

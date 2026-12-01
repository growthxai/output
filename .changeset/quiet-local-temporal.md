---
'@outputai/cli': patch
---

Fixed empty `TEMPORAL_*` environment variables being treated as set. Local Temporal commands now keep the profile settings, and a blank API key no longer enables TLS.

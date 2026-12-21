---
"tiklive": minor
---

Sturdier TikTok connection. The room lookup falls back to the public live page when TikTok's room API is rate limited or fails. The socket now acks only the batches that ask for it, echoing their `internalExt`, sends heartbeats with a sequence number, and tags each room join with a random enter ID, matching TikTok's own client. A silent socket is treated as dropped after 30 seconds instead of 60 (`idleTimeout`), so overlays recover from a dead connection sooner.

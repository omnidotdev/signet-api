---
"@omnidotdev/signet-api": patch
---

The signer IP in the audit trail no longer comes from a client-sent `x-real-ip` header or the left-most `x-forwarded-for` entry on self-hosted installs. Set `TRUSTED_PROXY_HEADERS=cf-connecting-ip` when the API runs behind Cloudflare.

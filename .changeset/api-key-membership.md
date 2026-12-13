---
"@omnidotdev/signet-api": patch
---

An API key now works only while the person who created it still belongs to the key's workspace. Membership is checked with Warden on every use (`AUTHZ_API_URL` and `AUTHZ_SERVICE_KEY`), so a former member's key can no longer read, void, or delete that workspace's documents; it gets `401 invalid_api_key`. When membership cannot be checked the request gets a retryable `503`, and in production, with `AUTHZ_API_URL` unset, workspace keys are refused. A person's keys for a workspace are also revoked when they are removed from it (`member.removed`), and all of their keys when their account is deleted (`user.deleted`)

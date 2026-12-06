---
"@omnidotdev/signet-api": minor
---

Signet now contributes to Omni's "Download your data" archive. Gatekeeper fetches `GET /account-export/:userId?personalWorkspaceId=<id>` with its own service key (`ACCOUNT_EXPORT_SERVICE_KEY`, sent as a bearer token; sessions and API keys are never accepted, and the route answers 503 while the key is unset). The answer lists what Signet keeps about the person (their saved signature's details, templates and their field layouts, API keys without their secrets, and documents sent outside a workspace) and every document in their personal workspace with its status, signers, fields, and tamper-evident audit trail. It never carries a signing link, access code, one-time code, key secret, or PDF or signature image bytes, says what is left out and how to get it, and is streamed as it is read, so a large workspace never has to fit in memory.

---
"@omnidotdev/signet-api": patch
---

Server logs no longer record signing links' tokens, signer names and emails, or field values when a database query fails. Failures are logged by their message and the database's own error, without the query's parameters.

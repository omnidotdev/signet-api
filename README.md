# 🖋 Signet API

Signet is Omni's provenance-first e-signature service: sign documents with a
cryptographically verifiable signature and a tamper-evident provenance trail,
fully self-hostable and freely embeddable across Omni products.

Status: in production at signet.omni.dev. The service (Elysia + Drizzle on
Postgres) runs send-for-signature end to end: multi-signer and sequential
flows, field placement, templates, email delivery, identity verification by
emailed one-time code, a tamper-evident provenance ledger, RFC 3161
timestamps, and a Certificate of Completion. Identity is Gatekeeper (OIDC),
PDFs can live in S3-compatible storage, and lifecycle events go to Vortex.

## What works today

- **PDF signing** (`src/lib/signing/pdfSigner.ts`): applies a detached PKCS#7
  (PAdES-style) signature over the full document ByteRange using a PKCS#12
  bundle. Built on `pdf-lib` and `@signpdf` (permissive MIT licensing, no
  copyleft in the critical path).
- **Signature inspection** (`inspectPdfSignature`): parses a signed PDF and
  reports the ByteRange and signer identity.
- **Provenance ledger** (`src/lib/provenance/ledger.ts`): an append-only,
  hash-chained event log that makes any tampering with signing history
  detectable. This is the Signet differentiator over commodity e-sign.

Signatures are independently verifiable with standard tooling, for example
poppler's `pdfsig`.

## API access

Send documents from your own systems with a managed API key. Create one on the
Profile page in Signet; the secret is shown once. Send it as a bearer token.
This creates a document from a PDF (or PNG, JPEG, or DOCX) and emails each
signer their link:

```sh
curl https://api.signet.omni.dev/api/documents \
  -H "Authorization: Bearer sgk_..." \
  -F file=@contract.pdf \
  -F 'signers=[{"name":"Ada Lovelace","email":"ada@example.com"}]'
```

A key acts as the account that created it, in the workspace that was active
then, and works on the same routes as the signed-in app (create and send
documents, templates, status, downloads). It works only while that account is
still a member of the workspace: membership is checked on every request, and
the key is revoked when the account leaves the workspace or is deleted (a key
whose account has left gets `401 invalid_api_key`; if membership cannot be
checked, the request gets a retryable `503`). Each key is limited to 120 requests a
minute (`429` with `Retry-After` beyond that). Keys are managed only from a
signed-in session, never with a key, and can be revoked at any time; a revoked
key stops working immediately (a request with an unknown or revoked key gets
`401 invalid_api_key`). Only a hash of each key is stored.

### Sending without an account

Without a key or session, `POST /api/documents` sends anonymously and returns
`manageUrl` and a `manageToken`. Send the token in the `x-signet-manage-token`
header to `GET /d/:id` (status), `GET /d/:id/signed`, and `POST /d/:id/void`.
An anonymous draft (`POST /api/drafts`) opens in the editor at its `editUrl`,
which asks for the token and submits it in the request body. The token never
goes in a URL.

### Review before sending

The app saves every upload as a draft first (`draft=true` on
`POST /api/documents`) and opens it in the field editor, so the sender sees the
document with each signer's fields before anyone is emailed. Sending the draft
(`POST /api/documents/:id/send`) emails each signer whose turn it is, except the
sender: when they are one of the signers, the response carries
`"signNow": true` and they sign in the app instead.

### Templates and bulk send

A template remembers its signer roles ("Signer 1", "Signer 2", ...) and every
field's role, options, and styling. Send one template to many recipients with
`POST /api/templates/:id/bulk-send`, up to 100 documents per request:

```json
{
  "rows": [
    [
      { "name": "Ada", "email": "ada@example.com" },
      { "name": "HR", "email": "hr@example.com" }
    ],
    [
      { "name": "Grace", "email": "grace@example.com" },
      { "name": "HR", "email": "hr@example.com" }
    ]
  ]
}
```

Each row gives a signer with an email for every role, in role order, and
becomes its own sent document. All rows are validated before anything is
created; a batch with an invalid row is rejected whole (`invalid_rows`, with
the row indexes).

### Document versions

A signed document is never edited. To change a contract, upload the new file to
`POST /api/documents/:id/revise` (multipart `file`). This creates the next
version as a draft, linked to the previous one, with the same signers, order,
settings, and field layout, to review and send. Blanks in the new file that
have no field yet (for example a date line) are detected and added, each given
to the signer whose signature is nearest. A document still out for
signature is voided first; a completed one is kept unchanged as the record of
what was signed.

Signing emails sent from the app come from the sender by name ("Ada
Lovelace via Signet"),
replies go to the sender, and an optional note (`message`, up to 1000
characters, on `POST /api/documents` or `POST /api/documents/:id/send`) is
shown in each one. Signers who have not signed are reminded every
`SIGNET_REMINDER_HOURS` (default 24). A request expires after
`expiresInDays` (default `SIGNET_EXPIRY_DAYS`, 120; `0` for never; longer
than 365 is capped at 365): signers get a last reminder 3 days before, and on expiry it stops
accepting signatures and the signers and sender are told. A signer removed
from a request, or moved to another address, is told their link no longer
works.

Each signature sends email: until the last one, the signer gets a receipt
and the sender hears who signed and who is left (in order, the next signer
also gets their link). The last signature sends every signer and the sender
the finished document, with the signed PDF and its Certificate of Completion
attached (or the link alone if the files are too large to attach).

While a document is out for signature, its preview and each later signer's
copy show the signatures collected so far. Only the sealed PDF, produced once
everyone has signed, carries the digital signature. Downloads are named after
the document (for example `Lease.pdf` and `Lease certificate.pdf`).

When a request still out for signature is voided, replaced, deleted, or
declined, each signer who was sent a link and has not signed is emailed that it
was canceled.

Deleting a workspace deletes its documents the same way, with their signers,
fields, audit trails, and stored PDFs, and the API keys scoped to it (Gatekeeper
`organization.deleted`, delivered by Vortex to `POST /webhooks/idp` and signed
with `IDP_WEBHOOK_SECRET`). Templates and saved signatures belong to a person's
account, not a workspace, and stay. The same route revokes a person's API keys
for a workspace they are removed from (`member.removed`) and all of their keys
when their account is deleted (`user.deleted`).

A person's "Download your data" archive (built by Gatekeeper) includes Signet's
part from `GET /account-export/:userId?personalWorkspaceId=<id>`, called with
`Authorization: Bearer <ACCOUNT_EXPORT_SERVICE_KEY>` (unset, every call is
refused). It lists the person's saved signature, templates, API keys, and
documents sent outside a workspace, and every document in their personal
workspace with its signers, fields, and audit trail. It never carries a signing
link, access code, one-time code, key secret, or PDF bytes, and is streamed as
it is read.

## Try it

```sh
bun install
bun test        # signing + provenance unit tests
bun run demo    # writes a signed PDF to ~/Downloads/signet-demo
```

## Roadmap (see plan)

`~/projects/omni/plans/2026-11-12-signet-gtm-parity-audit.md`

- SMS one-time codes and stronger identity verification tiers
- An embeddable signing widget
- TODO: sign with a document-signing certificate from a CA on the Adobe
  Approved Trust List (paid). Signatures are valid today, but PDF readers show
  the issuer as unknown because the signing CA is Omni's own

## License

Apache-2.0, &copy; Omni LLC.

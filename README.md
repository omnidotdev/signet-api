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

### Sensitive fields

A text field can be marked sensitive, for a value such as a taxpayer
identification number (`sensitive: true` on a field in the editor or a
template). A sensitive field can also require a format: `ssn`
(`###-##-####`) or `ein` (`##-#######`), checked when the signer submits
(`422 invalid_format` with the field ids). Required text or checkbox fields
that share a `groupId` are an either/or choice: filling any one satisfies the
group (the W-9's SSN and EIN boxes work this way).

A sensitive value is encrypted before it is stored (AES-256-GCM, keys in
`SIGNET_FIELD_KEYS` as a `version:base64key` list; new values use the highest
version, older versions stay listed to read older values). Without the key, a
document with a sensitive field cannot be sent or signed (`503
sensitive_fields_unavailable`). A sensitive field needs a signed-in sender, so
an anonymous draft cannot hold one.

The value is shown only masked, the last four digits visible (`***-**-6789`),
including on the progress copy while others still sign. `GET
/api/documents/:id` lists the masked values in `sensitiveFields`. A member of
the document's workspace (the sender, when it has no workspace) can reveal one
from a signed-in session with `POST /api/documents/:id/fields/:fieldId/reveal`;
API keys and product integrations cannot. Each reveal is written to the
provenance ledger (`field.revealed`), never with the value. The value never
appears in logs, emails, events, URLs, or the account export.

The sealed PDF carries the value, because it is the form. A document with a
sensitive field is never attached to an email: the completion email links to
it instead. A workspace member downloads it from a signed-in session, and a
signer downloads it with a fresh one-time code each time (`POST
/api/sign/:token/download/code` emails the code, then `POST
/api/sign/:token/download` with `{ "code": "..." }` returns the file; the plain
`GET /sign/:token/download` answers `403 code_required`). Every download is
written to the ledger (`document.downloaded`).

### Built-in templates

Every account can start from the built-in W-9 template (id `w9`), the official
IRS Form W-9 with its fields placed: name, business name, tax classification,
address, the SSN or EIN (sensitive), and the Part II signature and date. It is
listed first in `GET /api/templates` (`builtIn: true`).

### Sending a template with a cover document

`POST /api/templates/:id/send` creates one document from a template (saved or
built-in) and sends it. An optional `cover` (`{ "title", "text" }`, text in a
small markdown subset: `#` headings, paragraphs, `-` bullets, `1.` numbered
items, `**bold**`, `*italic*`, links, and inline code) is laid out as pages
placed before the template and ends with a signature and date line for the
first signer:

```json
{
  "signers": [{ "name": "Ada Lovelace", "email": "ada@example.com" }],
  "name": "Acme partner onboarding",
  "verification": "email_otp",
  "cover": { "title": "Acme partner agreement", "text": "# Terms\n\n..." }
}
```

It answers `201` with `documentId`, `status`, and `documentUrl`; signing links
are emailed, never returned. `"draft": true` creates it without sending.

An optional `countersign` (`{ "label": "Acme LLC, by Bea Owner" }`, needs a
`cover`) has the sender countersign the cover: they are added as the last
signer, with their own signature and date line on the cover under the label
and no field on the template, and the document is signed in order. The sender
is emailed their link (the usual signing request) once everyone before them
has signed, or signs in the app at `/documents/:id/sign`. Without a cover or
the sender's email it answers `400 invalid_countersign`.

### Product integrations

Other Omni products call Signet on behalf of the person using them, with no
API key to paste. Each product has its own secret in `SIGNET_INTEGRATION_KEYS`
(`name:secret`, comma separated) and sends it in `x-signet-integration-key`,
with the person (`x-signet-owner-id`, `x-signet-owner-email`,
`x-signet-owner-name`) and the workspace (`x-signet-organization-id`). The
person must be a member of the workspace, checked with Warden on every request
(`403 not_a_member`, or a retryable `503`). Mantle uses this to send a
partner's onboarding (the program agreement plus the W-9, which the sender
countersigns), and learns of progress from the `signet.signature.completed`,
`signet.document.completed` and `signet.document.voided` events, which carry
the document's `organizationId` (and, for a voided one, the `reason`) but
never a field value.

An integration may send an `idempotency-key` header (up to 255 printable
characters) with `POST /api/templates/:id/send`. A repeat of the key from the
same integration in the same workspace within 24 hours answers `200` with the
document the first request created and `"replayed": true`, emailing no one
again, so a retry after a timeout never sends a second request. A repeat while
the first is still running answers `409 idempotency_in_progress` (retry
shortly).

To catch up on events it missed, an integration may read, with its key and
`x-signet-organization-id` alone (no person):

- `GET /api/integrations/documents/:id`: the document's `status`,
  `completedAt`, and each signer's `orderIndex`, `status` and `signedAt` (no
  name, email, or field value)
- `GET /api/integrations/idempotency-keys/:key`: the `documentId` and `status`
  of the document its idempotent send created

Both answer `404` for a document or key the workspace does not hold.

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
attached (or the link alone if the files are too large to attach, or if the
document holds a sensitive field).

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
link, access code, one-time code, key secret, sensitive field value (only its
mask), or PDF bytes, and is streamed as it is read.

## Try it

```sh
bun install
bun test        # signing + provenance unit tests
bun run demo    # writes a signed PDF to ~/Downloads/signet-demo
```

### Client IP behind a proxy

The audit trail records each signer's IP. By default it is the right-most `X-Forwarded-For` entry, which the reverse proxy in front of the API (or signet-app) sets, and the socket address without one. A header such as `CF-Connecting-IP` is believed only when `TRUSTED_PROXY_HEADERS` names it (comma-separated, or `none`), because any client can send it: set `TRUSTED_PROXY_HEADERS=cf-connecting-ip` behind Cloudflare. Unset, it is trusted only on Kubernetes, where hosted Signet runs behind the Fractal edge; on your own Kubernetes cluster without Cloudflare, set `none`. Set `TRUSTED_PROXY_HOPS` when more than one proxy appends to `X-Forwarded-For`, or `TRUSTED_PROXY_HOPS=0` when nothing sits in front of the API, so only the socket address is used.

## Roadmap (see plan)

`~/projects/omni/plans/2026-11-12-signet-gtm-parity-audit.md`

- SMS one-time codes and stronger identity verification tiers
- An embeddable signing widget
- TODO: sign with a document-signing certificate from a CA on the Adobe
  Approved Trust List (paid). Signatures are valid today, but PDF readers show
  the issuer as unknown because the signing CA is Omni's own

## License

Apache-2.0, &copy; Omni LLC.

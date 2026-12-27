# @omnidotdev/signet-api

## 0.11.0

### Minor Changes

- [#141](https://github.com/omnidotdev/signet-api/pull/141) [`90a6db6`](https://github.com/omnidotdev/signet-api/commit/90a6db651f491a1bf9222c307a1735666a97e096) Thanks [@coopbri](https://github.com/coopbri)! - Other Omni products can now send documents through Signet on behalf of a workspace member, so connecting them takes no API key. Mantle uses this to send a partner their agreement and W-9.

- [#141](https://github.com/omnidotdev/signet-api/pull/141) [`90a6db6`](https://github.com/omnidotdev/signet-api/commit/90a6db651f491a1bf9222c307a1735666a97e096) Thanks [@coopbri](https://github.com/coopbri)! - Mark a text field as sensitive, for a tax ID like an SSN or EIN: its value is encrypted, shown only masked, never emailed, and each reveal or download of the signed copy is recorded. A built-in W-9 template is included, and a template can now be sent with an agreement placed before it.

- [#142](https://github.com/omnidotdev/signet-api/pull/142) [`e97b219`](https://github.com/omnidotdev/signet-api/commit/e97b219d88346d4be40f9623ce43387636941afa) Thanks [@coopbri](https://github.com/coopbri)! - A template sent with a cover document can now be countersigned by the sender, who signs the cover after everyone else and gets the usual email when it is their turn. Signature events now also say which workspace the document belongs to.

### Patch Changes

- [#137](https://github.com/omnidotdev/signet-api/pull/137) [`ebca488`](https://github.com/omnidotdev/signet-api/commit/ebca48833a34744f90c783b37c7d9e1e19f8dab0) Thanks [@coopbri](https://github.com/coopbri)! - An API key now works only while the person who created it still belongs to the key's workspace. Membership is checked with Warden on every use (`AUTHZ_API_URL` and `AUTHZ_SERVICE_KEY`), so a former member's key can no longer read, void, or delete that workspace's documents; it gets `401 invalid_api_key`. When membership cannot be checked the request gets a retryable `503`, and in production, with `AUTHZ_API_URL` unset, workspace keys are refused. A person's keys for a workspace are also revoked when they are removed from it (`member.removed`), and all of their keys when their account is deleted (`user.deleted`)

- [#149](https://github.com/omnidotdev/signet-api/pull/149) [`1b762df`](https://github.com/omnidotdev/signet-api/commit/1b762df81807b25f1ba0334b44fe68fbfacc6eae) Thanks [@coopbri](https://github.com/coopbri)! - The signer IP in the audit trail no longer comes from a client-sent `x-real-ip` header or the left-most `x-forwarded-for` entry on self-hosted installs. Set `TRUSTED_PROXY_HEADERS=cf-connecting-ip` when the API runs behind Cloudflare.

- [#144](https://github.com/omnidotdev/signet-api/pull/144) [`49723b9`](https://github.com/omnidotdev/signet-api/commit/49723b9766a1d8e6e1a725acf775e0d4586f10ba) Thanks [@coopbri](https://github.com/coopbri)! - Bold and italic text in a cover document now prints in bold and italic, and links and inline code show without their markdown marks.

- [#143](https://github.com/omnidotdev/signet-api/pull/143) [`0f4d194`](https://github.com/omnidotdev/signet-api/commit/0f4d19478e3a247fbf6b6ed6094fb0db795e55d4) Thanks [@coopbri](https://github.com/coopbri)! - A product sending through Signet can now retry a send safely without the signer getting a second request, and can check a document's progress if it missed an update.

- [#148](https://github.com/omnidotdev/signet-api/pull/148) [`213b580`](https://github.com/omnidotdev/signet-api/commit/213b5803bd1706de76db8832c806a684c375b4bd) Thanks [@coopbri](https://github.com/coopbri)! - Downloaded PDFs now have clean lowercase names, like `matterforge-partner-onboarding.pdf` and `matterforge-partner-onboarding-certificate.pdf`.

- [#140](https://github.com/omnidotdev/signet-api/pull/140) [`8bd8001`](https://github.com/omnidotdev/signet-api/commit/8bd8001060935c21ad0f2a42a96e8643bcb90a38) Thanks [@coopbri](https://github.com/coopbri)! - Server logs now record what kind of error happened and where, without the text of the error message.

- [#146](https://github.com/omnidotdev/signet-api/pull/146) [`1b8b436`](https://github.com/omnidotdev/signet-api/commit/1b8b436a869cc8aa5a1ca76602a14f27da6c6980) Thanks [@coopbri](https://github.com/coopbri)! - Signature lines on a document's cover page are now labeled "Signature:" and "Date:" in front of each line, with the signer's name, title and company listed under it.

- [#145](https://github.com/omnidotdev/signet-api/pull/145) [`fc4ea04`](https://github.com/omnidotdev/signet-api/commit/fc4ea04c8c2b279d5bee4bdab6924d56cfee99d8) Thanks [@coopbri](https://github.com/coopbri)! - A signature label can now have several lines (for example name, title and company), each drawn on its own line under the signature line.

## 0.10.0

### Minor Changes

- [#127](https://github.com/omnidotdev/signet-api/pull/127) [`655628a`](https://github.com/omnidotdev/signet-api/commit/655628a06fb7f4238cdc593e3d540eeebf5e95fa) Thanks [@coopbri](https://github.com/coopbri)! - Signet now contributes to Omni's "Download your data" archive. Gatekeeper fetches `GET /account-export/:userId?personalWorkspaceId=<id>` with its own service key (`ACCOUNT_EXPORT_SERVICE_KEY`, sent as a bearer token; sessions and API keys are never accepted, and the route answers 503 while the key is unset). The answer lists what Signet keeps about the person (their saved signature's details, templates and their field layouts, API keys without their secrets, and documents sent outside a workspace) and every document in their personal workspace with its status, signers, fields, and tamper-evident audit trail. It never carries a signing link, access code, one-time code, key secret, or PDF or signature image bytes, says what is left out and how to get it, and is streamed as it is read, so a large workspace never has to fit in memory.

- [#128](https://github.com/omnidotdev/signet-api/pull/128) [`000568d`](https://github.com/omnidotdev/signet-api/commit/000568d518c388b8de2b4a068561fdcb31380a3c) Thanks [@coopbri](https://github.com/coopbri)! - Include documents other people sent to a person's verified address, with their own part in each, in their "Download your data" archive

- [#116](https://github.com/omnidotdev/signet-api/pull/116) [`198fd05`](https://github.com/omnidotdev/signet-api/commit/198fd057d3ee32201288582e802f3b5191236e26) Thanks [@coopbri](https://github.com/coopbri)! - Deleting a workspace now deletes its Signet documents, with their signers, fields, audit trails, and stored PDFs, and the API keys scoped to it. Signers still holding a live link are told the request was canceled. Templates and saved signatures belong to a person's account and stay

### Patch Changes

- [#126](https://github.com/omnidotdev/signet-api/pull/126) [`c1e57aa`](https://github.com/omnidotdev/signet-api/commit/c1e57aaccf2de6adb179d667bec9e09ed786ca81) Thanks [@coopbri](https://github.com/coopbri)! - When a signature request is canceled, expires, or a signer is removed, the notice now lets the signer reply to the email to reach the sender, instead of only saying to contact them.

- [#114](https://github.com/omnidotdev/signet-api/pull/114) [`8b0ce5b`](https://github.com/omnidotdev/signet-api/commit/8b0ce5bd5c7c97d0ab8182da56f8281fcbf3fc89) Thanks [@coopbri](https://github.com/coopbri)! - Stop writing email addresses to the logs. Email sends now log only the recipient count and message id, by moving to `@omnidotdev/providers` v0.2.0.

## 0.9.1

### Patch Changes

- [#112](https://github.com/omnidotdev/signet-api/pull/112) [`a20b300`](https://github.com/omnidotdev/signet-api/commit/a20b30006fed23a702aee258aec077e31b21607b) Thanks [@coopbri](https://github.com/coopbri)! - Signatures now chain to the published Omni Signing Root CA, so a verifier that trusts the root reports the certificate as trusted (the signer certificate named the wrong issuer key). The manage token of an anonymous send is no longer put in URLs: it is returned as `manageToken` and sent in the `x-signet-manage-token` header, and the draft editor opens by submitting it in the request body

## 0.9.0

### Minor Changes

- [#110](https://github.com/omnidotdev/signet-api/pull/110) [`7840358`](https://github.com/omnidotdev/signet-api/commit/7840358ede5084de200c672e2c8407f023121701) Thanks [@coopbri](https://github.com/coopbri)! - The completion email now attaches the signed PDF and its Certificate of Completion, named after the document. If the files are too large to attach, the email goes out with the link only

### Patch Changes

- [#110](https://github.com/omnidotdev/signet-api/pull/110) [`7840358`](https://github.com/omnidotdev/signet-api/commit/7840358ede5084de200c672e2c8407f023121701) Thanks [@coopbri](https://github.com/coopbri)! - A request with an unknown or revoked API key is now refused with `401 invalid_api_key` instead of being handled as an anonymous send. An `expiresInDays` over 365 is capped at 365 instead of falling back to the default, and the decline email links straight to the document

## 0.8.0

### Minor Changes

- [#109](https://github.com/omnidotdev/signet-api/pull/109) [`eb0f027`](https://github.com/omnidotdev/signet-api/commit/eb0f027d6c1625cdc994c6f210ebcd6edf87527f) Thanks [@coopbri](https://github.com/coopbri)! - Signing emails now come from the sender by name, replies reach the sender, and the sender can add a note to signers. Reminders are labeled as reminders. Requests expire (120 days by default, adjustable or off), with a last reminder 3 days before and an email to signers and the sender on expiry. A signer removed from a request, or moved to another address, is told their link no longer works. An expired or canceled link now says so up front instead of failing at signing

- [#108](https://github.com/omnidotdev/signet-api/pull/108) [`76b292f`](https://github.com/omnidotdev/signet-api/commit/76b292f0953ad91710c1b170cdd0ff241c4d906b) Thanks [@coopbri](https://github.com/coopbri)! - Each signature on a document that others still have to sign now sends email: the signer gets a receipt, and the sender hears who signed and who is left. The sender's completion email links straight to the document

- [#106](https://github.com/omnidotdev/signet-api/pull/106) [`7e40983`](https://github.com/omnidotdev/signet-api/commit/7e40983938b04107c6e7d44d4b1de9f172de0ad1) Thanks [@coopbri](https://github.com/coopbri)! - While a document is out for signature, its preview (and each later signer's copy) shows the signatures collected so far. Downloads are named after the document as shown in the app (for example "Lease.pdf" and "Lease certificate.pdf") instead of generic names

### Patch Changes

- [#104](https://github.com/omnidotdev/signet-api/pull/104) [`6a26801`](https://github.com/omnidotdev/signet-api/commit/6a26801290b8c4300af6e13d83c90b716e316c34) Thanks [@coopbri](https://github.com/coopbri)! - The Certificate of Completion now labels identity checks, new versions, and signer changes, and shows any other event in sentence case instead of its raw lowercase name

## 0.7.0

### Minor Changes

- [#102](https://github.com/omnidotdev/signet-api/pull/102) [`dcf0118`](https://github.com/omnidotdev/signet-api/commit/dcf0118905f9149836cf082ccd4ff93286b7897d) Thanks [@coopbri](https://github.com/coopbri)! - Sending a draft no longer emails the sender when they are one of the signers; the response says `signNow` so the app opens signing directly

### Patch Changes

- [#100](https://github.com/omnidotdev/signet-api/pull/100) [`d7c1765`](https://github.com/omnidotdev/signet-api/commit/d7c1765f725787b4220c5c88891e3ebe0b04f4c4) Thanks [@coopbri](https://github.com/coopbri)! - Detected signature boxes sit on the signing line with room for a full-size mark, date boxes match the document's text size, the date field is always the date signed (a signer cannot change it), and signers holding a live link are emailed when a request is voided, replaced, deleted, or declined by another signer

## 0.6.1

### Patch Changes

- [#97](https://github.com/omnidotdev/signet-api/pull/97) [`6eabd34`](https://github.com/omnidotdev/signet-api/commit/6eabd341b5b48d904cecfef29a32c969147fb47a) Thanks [@coopbri](https://github.com/coopbri)! - A new version of a document now also gets fields for blanks it has no field for yet (such as a date beside a signature line), each assigned to the signer whose signature is nearest

## 0.6.0

### Minor Changes

- [#94](https://github.com/omnidotdev/signet-api/pull/94) [`aa47c63`](https://github.com/omnidotdev/signet-api/commit/aa47c63bfeda53d2b7412dede245b67a294791ad) Thanks [@coopbri](https://github.com/coopbri)! - Add document versions. `POST /api/documents/:id/revise` takes a new file (PDF,
  image, or Word) for a sent, completed, declined, or voided document and creates
  the next version as a draft linked to it, with the same signers, order, signing
  mode, verification setting, and field layout, ready to review and send. A
  document still out for signature is voided first (recorded in its audit trail);
  a completed one is never changed, so it remains the record of what was signed.
  Fields on pages the new file no longer has are dropped. Document details now
  include the version number and links to the previous and next versions.

### Patch Changes

- [#91](https://github.com/omnidotdev/signet-api/pull/91) [`43ff05b`](https://github.com/omnidotdev/signet-api/commit/43ff05bfb54b895f58e3124e503f755f30dd60ed) Thanks [@coopbri](https://github.com/coopbri)! - Size handwriting signatures to match the classic style. Script faces have very
  different letter proportions (the flowing face's lowercase is about half the
  height of the handwritten face's at the same point size), and a typed
  signature in a handwriting style was stamped smaller than the classic one, in
  places smaller than the date beside it. Each face is now sized from its own
  x-height so its lowercase stands as tall as the classic signature's, still
  shrinking to fit the field's width.

- [#93](https://github.com/omnidotdev/signet-api/pull/93) [`21a2903`](https://github.com/omnidotdev/signet-api/commit/21a29037601e337f282c8921d5bac06981ef6d14) Thanks [@coopbri](https://github.com/coopbri)! - Give each signer the date next to their own signature in side-by-side signature
  blocks. When a document is sent without placing fields by hand, dates were paired
  to signatures by height alone, so every date on a two-column signing line went
  to the first signer and was filled in when they signed, even if the other party
  signed days later. Dates now go to the nearest signature by true distance.

## 0.5.0

### Minor Changes

- [#88](https://github.com/omnidotdev/signet-api/pull/88) [`dd22364`](https://github.com/omnidotdev/signet-api/commit/dd22364da10f4a74a423d5a532cdda9342443243) Thanks [@coopbri](https://github.com/coopbri)! - Add managed API keys for programmatic sending. An account issues named keys
  (`POST /api/keys`, the `sgk_` secret is returned once and only its SHA-256 hash
  is stored), lists them (`GET /api/keys`), and revokes them (`DELETE
  /api/keys/:id`). A key sent as `Authorization: Bearer` acts as its owner in the
  workspace active when it was issued, on the same routes as the signed-in app. A
  presented key never falls back to a browser session, key management refuses
  key-authenticated requests, each key is rate limited (120 requests a minute by
  default, `429` with `Retry-After`), and an owner may hold up to 25 active keys.
  The README now documents API access, templates, and bulk send, and reflects
  what the service does today.

- [#82](https://github.com/omnidotdev/signet-api/pull/82) [`07bb155`](https://github.com/omnidotdev/signet-api/commit/07bb1554a2b3ed14ca21d2a89b640a609420020d) Thanks [@coopbri](https://github.com/coopbri)! - Let signers choose a handwriting style for a typed signature. Besides the classic
  oblique style, three bundled handwriting faces (Sacramento, Mr Dafoe, Homemade
  Apple, under the SIL Open Font License and Apache 2.0) are available. The chosen
  face is embedded, subset to the glyphs of the signer's name, into the sealed PDF
  for that signer's signature and initials; a name the face cannot render falls
  back to the classic style. The style is stored on the signer and on a user's
  saved signature. Unknown style values are stored as the classic default.

- [#85](https://github.com/omnidotdev/signet-api/pull/85) [`b12ddc4`](https://github.com/omnidotdev/signet-api/commit/b12ddc41c0f4b7cc1f8227c4babc6047d468b7e3) Thanks [@coopbri](https://github.com/coopbri)! - Templates now carry per-signer roles and the full field setup. Saving a
  multi-signer draft as a template records which signer role fills each field
  ("Signer 1", "Signer 2", ...) along with each field's options, requirement, date
  format, and color; starting from the template maps the given signers onto those
  roles in order and refuses a start that leaves a role without a signer
  (`signers_for_each_role`). Templates saved before roles existed keep working as
  single-role templates.
  
  Add bulk send: `POST /api/templates/:id/bulk-send` sends one template to up to
  100 recipients in one request. Each row (a signer with an email for every role)
  becomes its own sent document and its signers are emailed their links. Every row
  is validated before anything is created, so a bad batch never half-sends; a row
  that fails afterwards is reported without stopping the rest.

### Patch Changes

- [#86](https://github.com/omnidotdev/signet-api/pull/86) [`6164573`](https://github.com/omnidotdev/signet-api/commit/6164573c6e5ac9d9bd23d39da31500083f9a3302) Thanks [@coopbri](https://github.com/coopbri)! - Fix sending a document with signers from the upload form. The form sends its
  signer list as a JSON string, but the server framework JSON-parses multipart
  text fields that look like JSON, so the list arrived as an array and the request
  was rejected as invalid (422) before anything was created. `/api/documents` and
  `/api/drafts` now accept the signer list either way, and ignore malformed
  entries instead of failing.

- [#87](https://github.com/omnidotdev/signet-api/pull/87) [`cc46c2f`](https://github.com/omnidotdev/signet-api/commit/cc46c2f41b386ec1132511fec7aa4bf6205121f2) Thanks [@coopbri](https://github.com/coopbri)! - Harden error handling. The API no longer crashes when its database restarts or
  fails over: a dropped idle connection is logged and the pool reconnects, where
  previously the unhandled connection error took the whole process down. An
  unexpected failure now answers with a generic `internal_error` (details are
  logged server-side) instead of returning the raw exception message, a corrupt
  or unreadable image or Word upload is rejected as `unsupported_format` (415)
  rather than a 500, and a malformed template id returns not-found.

## 0.4.0

### Minor Changes

- [#80](https://github.com/omnidotdev/signet-api/pull/80) [`9bb0e94`](https://github.com/omnidotdev/signet-api/commit/9bb0e94f649683d4efc6acf6c788b1c95de305b0) Thanks [@coopbri](https://github.com/coopbri)! - Install headless LibreOffice (Writer) in the API image so DOCX uploads convert to
  PDF with full fidelity. This activates the office converter shipped alongside
  image upload: a Word document uploaded to sign or send is now rendered to PDF
  server-side instead of being rejected as an unsupported format.

- [#77](https://github.com/omnidotdev/signet-api/pull/77) [`f715211`](https://github.com/omnidotdev/signet-api/commit/f7152116ee3bf9c9bd39c743e747154ca33fb9d7) Thanks [@coopbri](https://github.com/coopbri)! - Accept image uploads (PNG, JPEG) when signing or sending a document, converting
  each to a single PDF page server-side so the rest of the signing pipeline is
  unchanged. Uploads are now recognized by their content (magic bytes), not only
  the browser-supplied MIME type. A headless office converter for DOCX is wired in
  but stays inactive until the converter binary is present in the runtime image, so
  a DOCX upload is rejected with a clean `unsupported_format` until then.

- [#73](https://github.com/omnidotdev/signet-api/pull/73) [`9b04296`](https://github.com/omnidotdev/signet-api/commit/9b04296546df9d7196fb94ab18fae0e3644ca8f7) Thanks [@coopbri](https://github.com/coopbri)! - Add sender-configurable field styling. A date field now carries a date format
  (ISO, US, EU, or a long "Month D, YYYY" style) that is applied when the signer
  signs, so the signed PDF renders the date in the sender's chosen style. Any field
  can carry an ink color (as `#rrggbb`) for its stamped mark, falling back to the
  default signing ink when unset. Both attributes round-trip through the field
  editor and the signer fill data.

## 0.3.0

### Minor Changes

- [#71](https://github.com/omnidotdev/signet-api/pull/71) [`5060413`](https://github.com/omnidotdev/signet-api/commit/5060413d9c69d34bf3392fa2b1b6dada1b2b2c2b) Thanks [@coopbri](https://github.com/coopbri)! - Add signer identity verification by emailed one-time code. When a sender
  requires it, a signer must enter a one-time code emailed to them before the
  fill page opens, and a signature is refused server-side until they do. The
  verification is recorded in the tamper-evident provenance chain and rendered
  per signer on the Certificate of Completion. Documents carry a new
  `verificationLevel` (`none` or `email_otp`); an authenticated owner signing
  their own copy is exempt.

## 0.2.0

### Minor Changes

- [#61](https://github.com/omnidotdev/signet-api/pull/61) [`d9e18df`](https://github.com/omnidotdev/signet-api/commit/d9e18dfa38f0b02012b179b2a61cdd113fbe709e) Thanks [@coopbri](https://github.com/coopbri)! - Strengthen the signing audit trail and enforce electronic-records consent. The signed provenance event now records the signer's origin IP address, browser user-agent, and email, and the Certificate of Completion renders the IP and device for each signer. ESIGN / UETA consent is now a hard gate: a signature is refused with `consent_required` unless the signer affirmatively consents, across the signer, sign-as-me, and self-sign paths.

## 0.1.0

### Minor Changes

- [#39](https://github.com/omnidotdev/signet-api/pull/39) [`b6192de`](https://github.com/omnidotdev/signet-api/commit/b6192debd7f2910ca03f3e3a5e4f45e56fe58f02) Thanks [@coopbri](https://github.com/coopbri)! - feat(fields): support checkbox fields

  A checkbox field now carries the signer's tick state ("true"/"") like a text field, and the signed PDF draws a check mark into any ticked box (an unticked box draws nothing). This lets documents include consent and acknowledgement checkboxes alongside signature, initials, date, and text fields.

- [#38](https://github.com/omnidotdev/signet-api/pull/38) [`39f7323`](https://github.com/omnidotdev/signet-api/commit/39f7323d8f27cd96003e5940b85668da5c7bc32d) Thanks [@coopbri](https://github.com/coopbri)! - feat(documents): correct a pending signer on a sent document

  Owners can now fix a typo in the name or reassign the email of a signer who has not yet signed or declined on a sent document. Changing the email rotates that signer's sign token (invalidating the old link) and re-sends the signing email; a signer who has already signed or declined is immutable, preserving the integrity of a captured signature. Exposed as `POST /api/documents/:id/signers/:signerId` (owner-scoped).

- [#41](https://github.com/omnidotdev/signet-api/pull/41) [`dc02ede`](https://github.com/omnidotdev/signet-api/commit/dc02edeedcec35e38a6d7aee80944f175519d452) Thanks [@coopbri](https://github.com/coopbri)! - feat(fields): support dropdown and radio fields

  A dropdown or radio field stores its choices (a new `options` column) and the signer's chosen option (like a text value), which is drawn into the signed PDF. Additive migration only.

- [`679c353`](https://github.com/omnidotdev/signet-api/commit/679c3533f2e25204a61dd20be511dc7596a68791) - feat: email signing links to signers via Herald

  When a signer email is provided, the signing link is emailed through the Herald
  notification provider. Degrades gracefully to a stdout noop when Herald is not
  configured, so send-for-signature still returns the link either way.

- [#12](https://github.com/omnidotdev/signet-api/pull/12) [`3066ae8`](https://github.com/omnidotdev/signet-api/commit/3066ae8556a9250d2fdbd8180b44618b49edee09) Thanks [@coopbri](https://github.com/coopbri)! - feat: load the signing identity from a mounted PKCS#12 file

  `loadServiceSigner` now accepts `SIGNET_SIGNER_P12_FILE` (with
  `SIGNET_SIGNER_PASSPHRASE_FILE`) in addition to the base64 env, so a
  cert-manager-managed keystore (the Omni-CA-issued signer cert, chain included)
  can be mounted and read directly. File takes precedence over base64; base64 and
  the ephemeral fallback are unchanged.

- [#35](https://github.com/omnidotdev/signet-api/pull/35) [`0fc072e`](https://github.com/omnidotdev/signet-api/commit/0fc072edefc6f557bb5c90096063e5ed903c6b7a) Thanks [@coopbri](https://github.com/coopbri)! - feat(sign): in-app signing for signed-in signers and saved signatures

  Adds session-authenticated endpoints so a signed-in user who is also a signer can sign a document in-app without the emailed capability link: `GET/POST /api/documents/:id/sign-as-me` and `.../sign-as-me/decline` resolve the user's signer by email and reuse the existing token-based signing flow (the capability token never leaves the server). Adds a per-user saved signature (`user_signature` table) with `GET/PUT /api/me/signature`, so an adopted signature is reused across a user's documents and devices. The post-sign notification side effects are factored into shared helpers used by both the token and in-app flows.

- [#10](https://github.com/omnidotdev/signet-api/pull/10) [`a9dca6e`](https://github.com/omnidotdev/signet-api/commit/a9dca6e90c7d4b1a7a52f3b47148152e5c92d81b) Thanks [@coopbri](https://github.com/coopbri)! - feat: store PDFs in object storage instead of inline in Postgres

  With S3-compatible object storage configured (Fractal object storage / Garage /
  MinIO via `S3_BUCKET`/`S3_ENDPOINT`/`S3_ACCESS_KEY_ID`/`S3_SECRET_ACCESS_KEY`),
  original and sealed PDFs are stored as objects and only a key is kept on the
  document row, keeping large blobs out of the database. With no storage
  configured, PDFs stay inline as base64 exactly as before. The switch is
  per-write and forward-only: existing inline rows keep working with no migration,
  and `/health` reports `objectStorage`.

- [#11](https://github.com/omnidotdev/signet-api/pull/11) [`660864e`](https://github.com/omnidotdev/signet-api/commit/660864e0eae3a349836bf8ff7a027f400cf74f91) Thanks [@coopbri](https://github.com/coopbri)! - feat: scope documents to the sender's workspace

  A signed-in sender's active workspace (Gatekeeper organization) is now read from
  userinfo via the `organization` OIDC scope and stamped on documents they create
  (`document.organization_id`). This is the service/data foundation for
  workspace-scoped visibility; anonymous sends and existing documents are
  unaffected.

- [#40](https://github.com/omnidotdev/signet-api/pull/40) [`b126606`](https://github.com/omnidotdev/signet-api/commit/b12660615b6f370c2ebd3016cfc9583361736f9f) Thanks [@coopbri](https://github.com/coopbri)! - feat(documents): owner-scoped add, edit, and remove signers on a draft

  Owner-session endpoints to manage a draft's signer roster, so the signed-in owner can add a signer, edit a signer's name/email, or remove a signer (never the last one) from the editor without a manage link: `POST`, `PATCH`, and `DELETE` on `/api/documents/:id/signers[/:signerId]`. The draft mutation logic is shared with the existing manage-token endpoints.

- [#45](https://github.com/omnidotdev/signet-api/pull/45) [`abe5ff6`](https://github.com/omnidotdev/signet-api/commit/abe5ff6de9761302ec2e42a24a54dd79b96f0e6a) Thanks [@coopbri](https://github.com/coopbri)! - feat(fields): scattered radio-button groups

  Radio fields can be placed as individual buttons linked by a `group_id` (new column), so one choice can be selected across buttons scattered on the page (DocuSign-style). Each radio button carries its label in `options[0]`; the signed PDF draws an outlined circle, filled for the chosen option, with the label beside it. Additive migration only.

- [#44](https://github.com/omnidotdev/signet-api/pull/44) [`fb514c2`](https://github.com/omnidotdev/signet-api/commit/fb514c2bf9b53d6c36786032a388f2589182c928) Thanks [@coopbri](https://github.com/coopbri)! - feat(fields): enforce required fields at signing

  Fields carry a `required` flag (already a column) through the editor and signer-fill data, and `signByToken` now refuses a signature while any required field the signer owns is unfilled (returns `missing_required`). Signature/initials are satisfied by the adopted signature and dates fill themselves.

- [`1814426`](https://github.com/omnidotdev/signet-api/commit/1814426e1c719cef0b63e5f59038dc26559ede96) - feat: add persisted send-for-signature with a tamper-evident provenance trail

  Documents, signers, and provenance events persist in Postgres. Shareable
  capability-token links let a sender request a signature and a signer sign from
  a link, with status tracking, signed-PDF download, and void.

- [#42](https://github.com/omnidotdev/signet-api/pull/42) [`52c5f46`](https://github.com/omnidotdev/signet-api/commit/52c5f468d6c1625128d6ebf1d1ce727a30c137a9) Thanks [@coopbri](https://github.com/coopbri)! - feat(documents): add and remove signers on a sent document

  Owners can now add a late approver to a sent document (appended, emailed their link) and remove a still-pending signer added in error. Signed or declined signers stay immutable, the last signer cannot be removed, and a removal that would strand the document (leaving only signed signers) is refused. The existing `POST`/`DELETE` signer endpoints now dispatch to the draft or sent path automatically.

- [#14](https://github.com/omnidotdev/signet-api/pull/14) [`8245e98`](https://github.com/omnidotdev/signet-api/commit/8245e984344353620b43e00b40748bd2e7eb4be5) Thanks [@coopbri](https://github.com/coopbri)! - feat: add, remove, and edit signers on a draft

  Senders can change who signs a document while it is still a draft: add a signer,
  remove one (their fields go with them, and order is renumbered), or edit a
  signer's name/email, from the editor or the API. The roster is locked once the
  document is sent, so a signature in progress can never be invalidated, and a
  document can never be left with zero signers. Each change is recorded in the
  provenance trail. The send email now uses the real document name.

- [#13](https://github.com/omnidotdev/signet-api/pull/13) [`bcb3623`](https://github.com/omnidotdev/signet-api/commit/bcb3623149ab70c299f4c0bb92d3b85929fe9eda) Thanks [@coopbri](https://github.com/coopbri)! - feat: Omni Signing Root CA for a trusted signer chain

  Add a reproducible generator (`bun signing:ca`) that mints an Omni Signing Root
  CA and a Signet signer certificate chained to it, bundled as a PKCS#12 whose
  signatures carry the full chain (fixing the self-signed "unknown issuer" state
  for verifiers that trust the Omni root). The public root CA is published at
  `/omni-signing-root-ca.pem`.

- [#8](https://github.com/omnidotdev/signet-api/pull/8) [`3a387ff`](https://github.com/omnidotdev/signet-api/commit/3a387ff36b98b1942cddd28ec4f0ce71a11daeda) Thanks [@coopbri](https://github.com/coopbri)! - feat: reusable templates and automatic signer reminders

  Senders can save a document's PDF and field layout as a reusable, account-scoped
  template and start new signing requests from it in one step. A background sweep
  emails signers who still have a document waiting on them, rate-limited per
  signer, respecting sequential signing order, and never after a signer has
  signed.

- [#17](https://github.com/omnidotdev/signet-api/pull/17) [`3762f4b`](https://github.com/omnidotdev/signet-api/commit/3762f4b557217c87972ec0386fdc8da283fb16b0) Thanks [@coopbri](https://github.com/coopbri)! - feat: RFC 3161 trusted timestamp on sealed documents

  When a document is sealed, Signet asks a Time-Stamping Authority (set via
  `SIGNET_TSA_URL`) to timestamp the sealed document's hash, proving when it was
  signed independent of Signet's clock. The TimeStampToken is recorded in the
  provenance ledger and the trusted time is exposed in the document status. Only
  the hash is sent to the TSA, and timestamping is best-effort, so a TSA outage
  never blocks sealing.

- [#9](https://github.com/omnidotdev/signet-api/pull/9) [`bc69625`](https://github.com/omnidotdev/signet-api/commit/bc69625a1f237396324a89b0a2c9e044f68b586e) Thanks [@coopbri](https://github.com/coopbri)! - feat: emit document and signature lifecycle CloudEvents to Vortex

  Signet now publishes `signet.document.created`, `signet.document.sent`,
  `signet.signature.completed`, `signet.document.completed`, and
  `signet.document.voided` events (source `omni.signet`) through the Vortex events
  provider, so billing, analytics, and integrations can react to signing activity.
  Emission is best-effort and fire-and-forget: a Vortex outage never blocks a
  signing operation, and with no Vortex configured the provider is a noop.

- [#16](https://github.com/omnidotdev/signet-api/pull/16) [`c946dfa`](https://github.com/omnidotdev/signet-api/commit/c946dfafd18ff2e79b8d4c20827d65e11918f815) Thanks [@coopbri](https://github.com/coopbri)! - feat: scope documents to workspaces with member access

  Documents are now workspace resources: the dashboard shows the active
  workspace's documents (visible to every member of that workspace) plus the
  sender's own, a lightweight workspace switcher lets a sender change the active
  workspace among the ones they belong to, and signed-document download is
  authorized by ownership or workspace membership. Workspace memberships come from
  the verified Gatekeeper userinfo on the session.

### Patch Changes

- [#15](https://github.com/omnidotdev/signet-api/pull/15) [`f5e47fd`](https://github.com/omnidotdev/signet-api/commit/f5e47fda217069de9809429aff1767cc6be584a6) Thanks [@coopbri](https://github.com/coopbri)! - fix: parse the signature CMS by its ASN.1 length

  `inspectPdfSignature` read the embedded signature by stripping trailing zeros
  from the placeholder region, which truncated a CMS whose final DER byte was
  legitimately `0x00` and threw "too few bytes to read ASN.1 value"
  nondeterministically. It now reads the CMS by its declared ASN.1 length.

- [#18](https://github.com/omnidotdev/signet-api/pull/18) [`32d242c`](https://github.com/omnidotdev/signet-api/commit/32d242c69e21fc85eec8289ce5dcbe0efdb97dad) Thanks [@coopbri](https://github.com/coopbri)! - fix: only auto-detect fields on real fill blanks

  Field auto-detection placed a field next to every prose mention of
  "sign"/"date"/"initials", producing dozens of false fields on a real document
  (43 on a 20-page agreement). It now detects a field only where there is an
  actual blank to fill (an underscore line), classifies a long signing line as a
  signature rather than the trailing "Date" label, and reads a label to the left
  of a separate blank.

- [#37](https://github.com/omnidotdev/signet-api/pull/37) [`6067e45`](https://github.com/omnidotdev/signet-api/commit/6067e45f4c7773f768abf5662b6a99de17e6ffef) Thanks [@coopbri](https://github.com/coopbri)! - feat(email): show the Signet logo and refine the decline callout

  The notification emails now lead with the Signet mark beside the wordmark (a hosted PNG, since email clients cannot render inline SVG). The decline-reason callout drops its accent left edge for a cleaner, plainer block.

- [#36](https://github.com/omnidotdev/signet-api/pull/36) [`4f21636`](https://github.com/omnidotdev/signet-api/commit/4f2163659e9cb33dfbbba188a3e23bff378ffc7b) Thanks [@coopbri](https://github.com/coopbri)! - feat(email): redesign the notification emails with a branded shell

  Signature-request, completion, and decline emails now share one warm, branded layout (`emailShell`): the Signet wordmark, a soft card on a citrine-tinted ground, a pill call-to-action, a plain-text link fallback, and a trust note, so they read as one product. User-supplied values (document name, signer name, decline reason) are HTML-escaped before interpolation.

- [#46](https://github.com/omnidotdev/signet-api/pull/46) [`6e43810`](https://github.com/omnidotdev/signet-api/commit/6e438102143b3e04436faec9f25d523fa53cfaa4) Thanks [@coopbri](https://github.com/coopbri)! - feat(signing): dates are fillable, defaulting to today

  A date field now carries the signer's own value (defaulting to today's date) instead of always stamping today, so a signer can enter an effective date or leave the default.

- [#43](https://github.com/omnidotdev/signet-api/pull/43) [`1821524`](https://github.com/omnidotdev/signet-api/commit/18215248ca3214168fafb97de0905d05eba1a7b6) Thanks [@coopbri](https://github.com/coopbri)! - feat(signing): expose the signer's color in the fill data

  The signer-fill payload now includes the signer's assigned color so the signing view can tint their fields in that color (per-signer coloring, like the field editor).

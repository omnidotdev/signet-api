import { createRequire } from "node:module";
import { Elysia, t } from "elysia";
import { createAccountExportRoutes } from "./lib/accountExport/routes.ts";
import {
  createApiKey,
  createRateLimiter,
  listApiKeys,
  resolveApiKey,
  revokeApiKey,
} from "./lib/auth/apiKeys.ts";
import { loadAuthConfig } from "./lib/auth/config.ts";
import {
  parseIntegrationKeys,
  resolveIntegration,
} from "./lib/auth/integrations.ts";
import {
  MembershipUnavailableError,
  membershipCheckFromEnv,
} from "./lib/auth/membership.ts";
import {
  buildAuthorizeUrl,
  completeLogin,
  createPkce,
  randomToken,
} from "./lib/auth/oidc.ts";
import type { Session } from "./lib/auth/session.ts";
import {
  signSession,
  signTransaction,
  verifySession,
  verifyTransaction,
} from "./lib/auth/session.ts";
import { FieldCipherUnavailableError } from "./lib/crypto/fieldCipher.ts";
import { getDb, runMigrations } from "./lib/db/client.ts";
import { pendingCancellation } from "./lib/documents/cancellation.ts";
import type { EditorField } from "./lib/documents/documentService.ts";
import {
  addSignerForOwner,
  addSignerToDraft,
  addSignerToSentDocument,
  buildCertificateForOwner,
  buildCertificateForToken,
  correctOwnedSigner,
  createDraft,
  createMultiSignerRequest,
  declineByToken,
  deleteOwnedDocument,
  documentName,
  documentNameForSignToken,
  ensureSignerOtp,
  getDocumentDetailForOwner,
  getDocumentFileForOwner,
  getEditorData,
  getEditorDataForOwner,
  getSignedPdf,
  getSignedPdfForMember,
  getSignedPdfForSignToken,
  getSignerFillData,
  getStatus,
  hasSensitiveFields,
  listWorkspaceDocuments,
  MAX_EXPIRY_DAYS,
  MESSAGE_MAX_LENGTH,
  remindOwnedDocument,
  removePendingSignerFromSent,
  removeSignerForOwner,
  removeSignerFromDraft,
  renameOwnedDocument,
  resendSignerOtp,
  reviseOwnedDocument,
  SensitiveRequiresAccountError,
  saveFields,
  saveFieldsForOwner,
  sendDraft,
  sendOwnedDraft,
  signByToken,
  signingEmailContext,
  updateDraftSigner,
  updateSignerForOwner,
  verificationStateFor,
  verifySignerAccess,
  verifySignerOtp,
  voidDocument,
} from "./lib/documents/documentService.ts";
import { expireDue, takeExpiringSoon } from "./lib/documents/expiry.ts";
import {
  bindIdempotencyKey,
  claimIdempotencyKey,
  isValidIdempotencyKey,
  releaseIdempotencyKey,
} from "./lib/documents/idempotency.ts";
import { ensurePdf, UnsupportedUploadError } from "./lib/documents/ingest.ts";
import { createIntegrationRoutes } from "./lib/documents/integrationRoutes.ts";
import { sendNotices } from "./lib/documents/sendNotices.ts";
import type { Viewer } from "./lib/documents/sensitiveAccess.ts";
import {
  downloadSealedSensitive,
  downloadWithCode,
  issueDownloadCode,
  revealSensitiveField,
  sensitiveFieldSummaries,
  signerDownloadNeedsCode,
} from "./lib/documents/sensitiveAccess.ts";
import { resolveMySignToken } from "./lib/documents/signAsMe.ts";
import { signNotices } from "./lib/documents/signNotices.ts";
import {
  BULK_SEND_MAX,
  bulkSendFromTemplate,
  createDraftFromTemplate,
  listTemplates,
  saveTemplateFromDraft,
  saveTemplateFromOwnedDraft,
  sendTemplate,
} from "./lib/documents/templateService.ts";
import { sendCancellationEmail } from "./lib/email/cancellationEmail.ts";
import type { CompletionFiles } from "./lib/email/completionEmail.ts";
import { sendCompletionEmail } from "./lib/email/completionEmail.ts";
import { sendDeclineEmail } from "./lib/email/declineEmail.ts";
import { sendExpiredEmail } from "./lib/email/expiredEmail.ts";
import type { SignatureRequestEmail } from "./lib/email/signatureRequestEmail.ts";
import { sendSignatureRequestEmail } from "./lib/email/signatureRequestEmail.ts";
import {
  sendSignedReceiptEmail,
  sendSignerProgressEmail,
} from "./lib/email/signProgressEmail.ts";
import { clientIp } from "./lib/http/clientIp.ts";
import { contentDisposition, pdfFileName } from "./lib/http/downloadName.ts";
import { parseSignersField } from "./lib/http/signersField.ts";
import { createIdpWebhookRoutes } from "./lib/idp/webhooks.ts";
import describeError, { stackFrames } from "./lib/logging/describeError.ts";
import { runReminders } from "./lib/reminders/reminderJob.ts";
import {
  getUserSignature,
  saveUserSignature,
} from "./lib/signatures/userSignature.ts";
import { signPdf } from "./lib/signing/pdfSigner.ts";
import { loadServiceSigner } from "./lib/signing/signerIdentity.ts";
import { pdfStorageEnabled } from "./lib/storage/pdfStore.ts";
import { editorPage } from "./lib/ui/editorPage.ts";
import {
  authBar,
  dashboardPage,
  landingPage,
  notFoundPage,
} from "./lib/ui/pages.ts";
import { signerFillPage } from "./lib/ui/signerFillPage.ts";
import { signerOtpPage } from "./lib/ui/signerOtpPage.ts";

// pdf.js browser build, served to the editor from the service (no CDN)
const requireFile = createRequire(import.meta.url);
const PDFJS_MAIN = requireFile.resolve("pdfjs-dist/build/pdf.min.mjs");
const PDFJS_WORKER = requireFile.resolve("pdfjs-dist/build/pdf.worker.min.mjs");
const js = (path: string) =>
  new Response(Bun.file(path), {
    headers: {
      "content-type": "text/javascript; charset=utf-8",
      "cache-control": "public, max-age=3600",
    },
  });

/**
 * Derive the signer's network identity for the audit trail from request
 * headers. The front end runs as a reverse proxy and forwards the one client
 * address it resolved as `x-forwarded-for`; see `clientIp` for which headers
 * are trusted. The user-agent is the signer's browser
 */
const actorFromHeaders = (
  headers: Record<string, string | undefined>,
  socketAddress?: string | null,
): { ip: string | null; userAgent: string | null } => ({
  ip: clientIp(headers, socketAddress),
  userAgent: headers["user-agent"] ?? null,
});

// the public Omni Signing Root CA, published so verifiers can trust the chain
const ROOT_CA_PATH = requireFile.resolve("../certs/omni-signing-root-ca.pem");

const signer = loadServiceSigner();
const port = Number(process.env.PORT ?? 3000);
const baseUrl = process.env.PUBLIC_BASE_URL ?? `http://localhost:${port}`;
// Signer links are hosted by the signet-app front end (a clean, native page on
// the app origin) rather than this API's own host. Falls back to the API when
// unset, so the API still works standalone
const appBaseUrl = process.env.SIGNET_APP_URL ?? baseUrl;
const hasDb = Boolean(process.env.DATABASE_URL);

const authConfig = loadAuthConfig(baseUrl);
const authEnabled = authConfig !== null;
const secureCookies = baseUrl.startsWith("https");

const SESSION_COOKIE = "signet_session";

// the signers of a multipart create request: sent as a JSON string, but Elysia
// may hand it over already parsed, so accept either (see parseSignersField)
const SIGNERS_FIELD = t.Union([
  t.String(),
  t.Array(t.Record(t.String(), t.Unknown())),
]);

// uploads a sender can turn into a signable PDF; the bytes are verified by magic
// number in ensurePdf, this is only the first-pass MIME gate (DOCX fidelity needs
// the office converter in the runtime image, otherwise it is rejected cleanly)
const UPLOAD_FILE = t.File({
  type: [
    "application/pdf",
    "image/png",
    "image/jpeg",
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  ],
});
const TX_COOKIE = "signet_tx";
const SESSION_MAX_AGE = 60 * 60 * 24 * 7;

if (hasDb) {
  await runMigrations();
} else {
  console.warn(
    "DATABASE_URL not set, send-for-signature disabled (quick-sign still works)",
  );
}
const IDP_WEBHOOK_SECRET = process.env.IDP_WEBHOOK_SECRET;
if (hasDb && !IDP_WEBHOOK_SECRET) {
  console.warn(
    "IDP_WEBHOOK_SECRET not set, deleting a workspace's documents on workspace deletion disabled",
  );
}
// a managed API key works only while its owner still belongs to the key's
// workspace, asked of Warden on every use
const isWorkspaceMember = membershipCheckFromEnv();
if (hasDb && !process.env.AUTHZ_API_URL) {
  if (process.env.NODE_ENV === "production") {
    console.error(
      "AUTHZ_API_URL not set, API keys issued for a workspace are refused (membership cannot be checked)",
    );
  } else {
    console.warn(
      "AUTHZ_API_URL not set, API key workspace membership is assumed (development only)",
    );
  }
}
if (!authEnabled) {
  console.warn(
    "SIGNET_OAUTH_CLIENT_ID/SECRET or SIGNET_SESSION_SECRET not set, sender accounts disabled (anonymous send still works)",
  );
}

const html = (markup: string) =>
  new Response(markup, { headers: { "content-type": "text/html" } });

/** A 303 redirect, so a form POST lands the browser on a fresh GET (PRG) */
const seeOther = (location: string) =>
  new Response(null, { status: 303, headers: { location } });

/** The HTTP status for a refused signature */
const signErrorStatus = (error?: string): number => {
  switch (error) {
    case "not_found":
      return 404;
    case "locked":
      return 401;
    case "consent_required":
    case "invalid_format":
      return 422;
    case "verification_required":
      return 403;
    case "sensitive_fields_unavailable":
      return 503;
    default:
      return 409;
  }
};

/** A signer-facing message for a failed one-time-code check */
const otpErrorMessage = (error?: string): string => {
  switch (error) {
    case "expired":
      return "That code has expired. Resend to get a new one.";
    case "too_many_attempts":
      return "Too many attempts. Resend to get a new code.";
    case "no_code":
      return "Resend a code to continue.";
    default:
      return "That code is not right. Check it and try again.";
  }
};
const pdfResponse = (
  bytes: Uint8Array,
  filename: string,
  disposition: "attachment" | "inline" = "attachment",
) =>
  new Response(bytes, {
    headers: {
      "content-type": "application/pdf",
      "content-disposition": contentDisposition(disposition, filename),
    },
  });

/**
 * Send the emails a signature sets off (see signNotices). Shared by the token
 * signer flow and the in-app sign flow so both behave identically.
 */
/** The manage token of an anonymous sender, sent as a header (never a URL) */
const manageTokenOf = (headers: Record<string, string | undefined>): string =>
  headers["x-signet-manage-token"] ?? "";

/** A small form that opens the editor by POSTing the manage token */
const editorTokenPage = (id: string): string =>
  `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Open the editor</title><body style="font:15px system-ui;max-width:28rem;margin:4rem auto;padding:0 1rem"><h1 style="font-size:1.3rem">Open the editor</h1><p>Enter the manage token you received when you created this draft.</p><form method="post" action="/d/${encodeURIComponent(id)}/edit"><input name="token" type="password" autocomplete="off" required style="width:100%;padding:.5rem;margin:.5rem 0"><button type="submit" style="padding:.5rem 1rem">Open</button></form></body>`;

/**
 * Read a sender's expiry choice: whole days, 0 for never and capped at the
 * maximum, or undefined (the default) when it is not a whole number
 */
const parseExpiryDays = (raw: unknown): number | undefined => {
  if (raw === undefined || raw === null || raw === "") return undefined;
  const days = Number(raw);
  if (!Number.isInteger(days) || days < 0) return undefined;
  return Math.min(days, MAX_EXPIRY_DAYS);
};

/**
 * Email a signer their link, adding who sent the document, their note, and the
 * expiry, so every signing email (first send, reminder, or hand-off) matches
 */
const sendSigningLink = async (
  documentId: string,
  email: SignatureRequestEmail,
): Promise<void> => {
  const context = await signingEmailContext(getDb(), documentId).catch(
    () => null,
  );
  await sendSignatureRequestEmail({ ...email, ...context });
};

/** Email each signer whose request expires soon, then each one that expired */
const runExpiry = async (now: Date) => {
  for (const doc of await takeExpiringSoon(getDb(), now)) {
    for (const r of doc.recipients) {
      await sendSigningLink(doc.documentId, {
        to: r.email,
        signerName: r.name,
        documentName: doc.documentName,
        signUrl: `${appBaseUrl}/sign/${r.signToken}`,
        kind: "expiring",
      });
    }
  }
  for (const doc of await expireDue(getDb(), now)) {
    for (const r of doc.recipients) {
      void sendCancellationEmail({
        to: r.email,
        signerName: r.name,
        documentName: doc.documentName,
        reason: "expired",
        sender: doc.sender,
      });
    }
    if (doc.ownerEmail) {
      void sendExpiredEmail({
        to: doc.ownerEmail,
        documentName: doc.documentName,
        signed: doc.signed,
        unsigned: doc.unsigned,
        manageUrl: `${appBaseUrl}/documents/${doc.documentId}`,
      });
    }
  }
};

/**
 * The sealed PDF and certificate of a finished document, read once to attach to
 * every completion email; null when they cannot be read (the emails then carry
 * the link only)
 */
const completionFiles = async (
  signToken: string | undefined,
  documentId: string | undefined,
): Promise<CompletionFiles | null> => {
  if (!signToken || !documentId) return null;
  try {
    const db = getDb();
    // a document holding a sensitive value is never attached to any email
    if (await hasSensitiveFields(db, documentId)) return null;
    const signedPdf = await getSignedPdfForSignToken(db, signToken);
    if (!signedPdf) return null;
    const certificatePdf = await buildCertificateForToken(db, signToken).catch(
      () => null,
    );
    return { signedPdf, certificatePdf };
  } catch (err) {
    console.warn(
      "[signet] could not read the finished files to attach",
      describeError(err),
    );
    return null;
  }
};

const notifyAfterSign = async (
  result: Awaited<ReturnType<typeof signByToken>>,
) => {
  const isProtected =
    result.completion && result.documentId
      ? await hasSensitiveFields(getDb(), result.documentId).catch(() => true)
      : false;
  const finished = result.completion
    ? completionFiles(
        result.completion.signers[0]?.signToken,
        result.documentId,
      )
    : Promise.resolve(null);
  for (const notice of signNotices(result, appBaseUrl, {
    protected: isProtected,
  })) {
    switch (notice.kind) {
      case "request":
        if (result.documentId)
          void sendSigningLink(result.documentId, notice.email);
        break;
      case "completion":
        void finished.then((files) => sendCompletionEmail(notice.email, files));
        break;
      case "receipt":
        void sendSignedReceiptEmail(notice.email);
        break;
      case "progress":
        void sendSignerProgressEmail(notice.email);
        break;
    }
  }
};

/**
 * Tell each signer still holding a live link that the request was canceled, so
 * a dead link in their inbox is never a surprise
 */
const notifyCanceled = (
  pending: Awaited<ReturnType<typeof pendingCancellation>>,
  reason: "withdrawn" | "declined",
) => {
  for (const r of pending.recipients) {
    void sendCancellationEmail({
      to: r.email,
      signerName: r.name,
      documentName: pending.documentName,
      reason,
      sender: pending.sender,
    });
  }
};

/** Notify the sender when a signer declines, shared by both decline flows */
const notifyAfterDecline = (
  result: Awaited<ReturnType<typeof declineByToken>>,
  reason: string | null,
) => {
  if (!result.ok) return;
  // the other signers' links died with the decline
  notifyCanceled(
    {
      documentName: result.documentName ?? "",
      recipients: result.canceled ?? [],
      sender: result.sender ?? { name: null, email: null },
    },
    "declined",
  );
  if (!result.ownerEmail) return;
  void sendDeclineEmail({
    to: result.ownerEmail,
    documentName: result.documentName ?? "your document",
    signerName: result.signerName ?? "A signer",
    reason,
    manageUrl: `${appBaseUrl}/documents${result.documentId ? `/${result.documentId}` : ""}`,
  });
};

const SERVICE_KEY = process.env.SIGNET_SERVICE_KEY;

// other Omni products calling on a person's behalf (see integrations)
const INTEGRATIONS = parseIntegrationKeys(process.env.SIGNET_INTEGRATION_KEYS);
if (hasDb && INTEGRATIONS.length === 0) {
  console.warn(
    "SIGNET_INTEGRATION_KEYS not set, product integrations (e.g. Mantle partner onboarding) disabled",
  );
}

/**
 * The person asking, for sensitive-field access: only an interactive session
 * (the app or a browser sign-in) counts, never an API key or an integration
 */
const viewerOf = (session: Session): Viewer => ({
  sub: session.sub,
  email: session.email,
  workspaceIds: (session.workspaces ?? []).map((w) => w.id),
  interactive: !session.apiKeyId && !session.integration,
});

/** The sender's display name from the app proxy, sent URL-encoded */
const decodeHeaderName = (raw: string | undefined): string | undefined => {
  if (!raw) return undefined;
  try {
    return decodeURIComponent(raw).trim().slice(0, 200) || undefined;
  } catch {
    return undefined;
  }
};

// each managed API key gets its own request budget so one integration cannot
// flood the service
const API_KEY_RATE_LIMIT = Number(process.env.SIGNET_API_KEY_RATE_LIMIT ?? 120);
const apiKeyLimiter = createRateLimiter({
  limit: API_KEY_RATE_LIMIT,
  windowMs: 60_000,
});

const app = new Elysia()
  // An unexpected failure answers with a generic error and logs the detail
  // server-side, so raw exception messages never reach a client. Validation,
  // not-found, and deliberate statuses keep their own responses
  .onError(({ code, error, request, route, set }) => {
    // a document with a sensitive field cannot go out without the field key,
    // and a draft without an account cannot hold one
    if (error instanceof FieldCipherUnavailableError) {
      set.status = 503;
      return { ok: false, error: error.code };
    }
    if (error instanceof SensitiveRequiresAccountError) {
      set.status = 400;
      return { ok: false, error: error.code };
    }
    if (code !== "UNKNOWN" && code !== "INTERNAL_SERVER_ERROR") return;
    // The log names the route's pattern, what the error is and where it came
    // from: a path carries a signing token, and a failed query's message its
    // parameters (signer details, field values)
    console.error(
      [
        `[signet] unhandled error ${request.method} ${route}: ${describeError(error)}`,
        ...stackFrames(error),
      ].join("\n"),
    );
    set.status = 500;
    return { ok: false, error: "internal_error" };
  })
  // "Download your data": Gatekeeper fetches Signet's part of a person's
  // archive with its own service key. Mounted before the session and API key
  // resolution below, which would otherwise read its bearer as an API key
  .use(hasDb ? createAccountExportRoutes({ getDb }) : new Elysia())
  // read-only document status for product integrations catching up on missed
  // events; authenticated by the integration key alone, never a person
  .use(
    hasDb
      ? createIntegrationRoutes({
          getDb,
          integrations: INTEGRATIONS,
          take: (name) => apiKeyLimiter.take(`integration:${name}`),
        })
      : new Elysia(),
  )
  // Resolve the signed-in sender. The signet-app front end proxies signed-in
  // requests server-to-server with no cookie, passing the user's identity in
  // headers authenticated by a shared service key; everything else reads the
  // session cookie as before
  .derive(async ({ cookie, headers }) => {
    // a managed API key (Authorization: Bearer sgk_...) acts as its owner. A
    // presented bearer never falls back to the cookie, so a bad or revoked key
    // is plainly unauthenticated rather than riding a browser session
    const authorization = headers.authorization;
    if (authorization?.toLowerCase().startsWith("bearer ")) {
      const key = authorization.slice("bearer ".length).trim();
      if (!hasDb) return { session: null };
      try {
        return {
          session: await resolveApiKey(getDb(), key, isWorkspaceMember),
        };
      } catch (err) {
        if (!(err instanceof MembershipUnavailableError)) throw err;
        console.error(
          "[signet] API key membership check unavailable",
          describeError(err.cause ?? err),
        );
        return { session: null, membershipUnavailable: true };
      }
    }
    // another Omni product acting for a workspace member
    if (headers["x-signet-integration-key"] !== undefined) {
      if (!hasDb) return { session: null };
      try {
        const result = await resolveIntegration(
          INTEGRATIONS,
          headers,
          isWorkspaceMember,
        );
        return result.ok
          ? { session: result.session }
          : { session: null, integrationError: result.error };
      } catch (err) {
        if (!(err instanceof MembershipUnavailableError)) throw err;
        console.error(
          "[signet] integration membership check unavailable",
          describeError(err.cause ?? err),
        );
        return { session: null, membershipUnavailable: true };
      }
    }
    const ownerId = headers["x-signet-owner-id"];
    if (
      SERVICE_KEY &&
      headers["x-signet-service-key"] === SERVICE_KEY &&
      ownerId
    ) {
      const organizationId = headers["x-signet-organization-id"] || undefined;
      const session: Session = {
        sub: ownerId,
        email: headers["x-signet-owner-email"] ?? "",
        name: decodeHeaderName(headers["x-signet-owner-name"]),
        organizationId,
        workspaces: organizationId ? [{ id: organizationId }] : undefined,
      };
      return { session };
    }
    const raw = cookie[SESSION_COOKIE]?.value;
    const token = typeof raw === "string" ? raw : undefined;
    return {
      session:
        authEnabled && authConfig
          ? await verifySession(token, authConfig.sessionSecret)
          : null,
    };
  })
  .onBeforeHandle(
    ({ session, headers, set, membershipUnavailable, integrationError }) => {
      // a key whose owner's membership cannot be confirmed is refused, but as a
      // retryable outage rather than an invalid key
      if (membershipUnavailable) {
        set.status = 503;
        set.headers["retry-after"] = "30";
        return { ok: false, error: "temporarily_unavailable" };
      }
      // a presented key that is unknown, revoked, or whose owner has left its
      // workspace is refused outright, never treated as an anonymous request
      // that could still send
      if (
        !session &&
        headers.authorization?.toLowerCase().startsWith("bearer ")
      ) {
        set.status = 401;
        return { ok: false, error: "invalid_api_key" };
      }
      // a product integration with a bad key, or acting for someone outside
      // the workspace, is refused outright
      if (integrationError) {
        set.status = integrationError === "not_a_member" ? 403 : 401;
        return { ok: false, error: integrationError };
      }
      if (session?.apiKeyId && !apiKeyLimiter.take(session.apiKeyId)) {
        set.status = 429;
        set.headers["retry-after"] = "60";
        return { ok: false, error: "rate_limited" };
      }
      if (
        session?.integration &&
        !apiKeyLimiter.take(`integration:${session.integration}`)
      ) {
        set.status = 429;
        set.headers["retry-after"] = "60";
        return { ok: false, error: "rate_limited" };
      }
    },
  )
  .get("/", ({ session }) =>
    html(landingPage(authEnabled ? authBar(session?.email) : "")),
  )
  .get("/health", () => ({
    status: "ok",
    signer: signer.commonName,
    db: hasDb,
    auth: authEnabled,
    objectStorage: pdfStorageEnabled(),
  }))
  // pdf.js assets for the editor
  // the Omni Signing Root CA (PEM), so verifiers can trust Signet's chain
  .get(
    "/omni-signing-root-ca.pem",
    () =>
      new Response(Bun.file(ROOT_CA_PATH), {
        headers: {
          "content-type": "application/x-pem-file",
          "cache-control": "public, max-age=86400",
        },
      }),
  )
  // Gatekeeper identity events (a deleted workspace's documents go with it)
  .use(
    hasDb
      ? createIdpWebhookRoutes({
          getDb,
          webhookSecret: IDP_WEBHOOK_SECRET,
          notifyCanceled: (canceled) => {
            for (const pending of canceled)
              notifyCanceled(pending, "withdrawn");
          },
        })
      : new Elysia(),
  )
  .get("/assets/pdf/pdf.min.mjs", () => js(PDFJS_MAIN))
  .get("/assets/pdf/pdf.worker.min.mjs", () => js(PDFJS_WORKER))
  // stateless quick-sign
  .post(
    "/api/sign",
    async ({ body, set }) => {
      // ESIGN / UETA: require the self-signer to affirm electronic-records
      // consent before the document is stamped (the form sends "true")
      if (body.consent !== "true") {
        set.status = 422;
        return { ok: false, error: "consent_required" };
      }
      let input: Uint8Array;
      try {
        input = await ensurePdf(
          new Uint8Array(await body.file.arrayBuffer()),
          body.file.name,
        );
      } catch (e) {
        if (e instanceof UnsupportedUploadError) {
          set.status = 415;
          return { ok: false, error: "unsupported_format" };
        }
        throw e;
      }
      const signed = await signPdf(input, signer.pkcs12, {
        name: body.name || signer.commonName,
        reason: "Signed with Signet",
        passphrase: signer.passphrase,
      });
      return pdfResponse(signed, pdfFileName(body.file.name));
    },
    {
      body: t.Object({
        file: UPLOAD_FILE,
        name: t.Optional(t.String()),
        consent: t.Optional(t.String()),
      }),
    },
  );

if (authEnabled && authConfig) {
  const cfg = authConfig;

  app
    // start the OIDC login: stash state/nonce/PKCE, redirect to Gatekeeper
    .get("/login", async ({ cookie, set }) => {
      const state = randomToken();
      const nonce = randomToken();
      const { verifier, challenge } = createPkce();
      const tx = await signTransaction(
        { state, nonce, verifier, returnTo: "/dashboard" },
        cfg.sessionSecret,
      );
      cookie[TX_COOKIE]?.set({
        value: tx,
        httpOnly: true,
        secure: secureCookies,
        sameSite: "lax",
        path: "/",
        maxAge: 600,
      });
      set.status = 302;
      set.headers.location = await buildAuthorizeUrl(cfg, {
        state,
        nonce,
        challenge,
      });
      return null;
    })
    // OIDC callback: validate, exchange, open a session
    .get("/auth/callback", async ({ query, cookie, set }) => {
      const rawTx = cookie[TX_COOKIE]?.value;
      const tx = await verifyTransaction(
        typeof rawTx === "string" ? rawTx : undefined,
        cfg.sessionSecret,
      );
      cookie[TX_COOKIE]?.remove();
      const code = typeof query.code === "string" ? query.code : undefined;
      const state = typeof query.state === "string" ? query.state : undefined;

      set.status = 302;
      if (!tx || !code || !state || tx.state !== state) {
        set.headers.location = "/?auth_error=1";
        return null;
      }
      try {
        const session = await completeLogin(cfg, code, tx.verifier, tx.nonce);
        const token = await signSession(session, cfg.sessionSecret);
        cookie[SESSION_COOKIE]?.set({
          value: token,
          httpOnly: true,
          secure: secureCookies,
          sameSite: "lax",
          path: "/",
          maxAge: SESSION_MAX_AGE,
        });
        set.headers.location = tx.returnTo || "/dashboard";
      } catch (err) {
        console.warn("[signet] login failed", describeError(err));
        set.headers.location = "/?auth_error=1";
      }
      return null;
    })
    // sign out
    .post("/logout", ({ cookie, set }) => {
      cookie[SESSION_COOKIE]?.remove();
      set.status = 302;
      set.headers.location = "/";
      return null;
    });
}

if (hasDb) {
  const db = getDb();

  // periodically remind signers with a document waiting on them
  const reminderHours = Number(process.env.SIGNET_REMINDER_HOURS ?? 24);
  if (reminderHours <= 0) {
    console.warn("SIGNET_REMINDER_HOURS=0, signer reminders disabled");
  }
  const intervalMs = reminderHours * 60 * 60 * 1000;
  // expire first, so nobody is reminded about a request that just expired
  const sweep = async () => {
    await runExpiry(new Date()).catch((err) =>
      console.warn("[signet] expiry sweep failed", describeError(err)),
    );
    if (reminderHours > 0) {
      await runReminders(db, appBaseUrl, intervalMs, (email, documentId) =>
        sendSigningLink(documentId, email),
      ).catch((err) =>
        console.warn("[signet] reminder sweep failed", describeError(err)),
      );
    }
  };
  setInterval(sweep, 60 * 60 * 1000).unref();
  setTimeout(sweep, 60 * 1000).unref();

  app
    // the signed-in sender's documents (scoped to their active workspace), so
    // the app can show a "Your documents" list instead of stranding uploads
    .get("/api/documents", async ({ session, set }) => {
      if (!session) {
        set.status = 401;
        return { documents: [] };
      }
      const documents = await listWorkspaceDocuments(
        db,
        session.sub,
        session.organizationId,
      );
      return { documents };
    })
    // create a signing request, returns shareable links
    .post(
      "/api/documents",
      async ({ body, session, set }) => {
        let pdf: Uint8Array;
        try {
          pdf = await ensurePdf(
            new Uint8Array(await body.file.arrayBuffer()),
            body.file.name,
          );
        } catch (e) {
          if (e instanceof UnsupportedUploadError) {
            set.status = 415;
            return { error: "unsupported_format" };
          }
          throw e;
        }
        const documentName = body.name || body.file.name || "Document";

        // Multi-signer send: a JSON `signers` array ([{name,email?}]) takes
        // precedence. Each party is auto-assigned their own signing line and
        // emailed their link (sequential sends email only the first signer now)
        let parsedSigners = parseSignersField(body.signers);
        if (parsedSigners.length === 0 && body.signerName) {
          parsedSigners = [
            { name: body.signerName, email: body.signerEmail || undefined },
          ];
        }
        if (parsedSigners.length === 0) {
          set.status = 400;
          return { error: "no_signers" };
        }

        const sequential = body.signingMode === "sequential";
        // save without sending when the caller asks to (a draft); drafts are
        // owner-only, so ignore the flag for an anonymous sender
        const draft = body.draft === "true" && Boolean(session?.sub);
        const req = await createMultiSignerRequest(db, {
          name: documentName,
          pdf,
          signers: parsedSigners,
          signingMode: sequential ? "sequential" : "parallel",
          verificationLevel:
            body.verificationLevel === "email_otp" ? "email_otp" : "none",
          draft,
          ownerId: session?.sub,
          organizationId: session?.organizationId,
          ownerEmail: session?.email,
          senderName: session?.name,
          message: body.message,
          expiresInDays: parseExpiryDays(body.expiresInDays),
        });

        // email each signer their link unless this is a draft; in sequential
        // mode only the first is notified now, the rest as each predecessor
        // finishes (see signByToken)
        if (!draft) {
          const toNotify = sequential ? req.signers.slice(0, 1) : req.signers;
          for (const s of toNotify) {
            if (!s.email) continue;
            await sendSigningLink(req.id, {
              to: s.email,
              signerName: s.name,
              documentName,
              signUrl: `${appBaseUrl}/sign/${s.signToken}`,
            });
          }
        }

        const first = req.signers[0];
        set.status = 201;
        return {
          id: req.id,
          draft,
          // the first signer's link, for the "share this link" affordance
          signUrl: first ? `${appBaseUrl}/sign/${first.signToken}` : undefined,
          signers: req.signers.map((s) => ({
            name: s.name,
            signUrl: `${appBaseUrl}/sign/${s.signToken}`,
          })),
          // the manage token goes in the x-signet-manage-token header of
          // /d/:id requests, never in a URL
          manageUrl: `${baseUrl}/d/${req.id}`,
          manageToken: req.manageToken,
        };
      },
      {
        body: t.Object({
          file: UPLOAD_FILE,
          name: t.Optional(t.String()),
          // legacy single-signer fields (kept for back-compat)
          signerName: t.Optional(t.String()),
          signerEmail: t.Optional(t.String()),
          // preferred: a JSON array of { name, email? }
          signers: t.Optional(SIGNERS_FIELD),
          signingMode: t.Optional(t.String()),
          // "email_otp" to require signers to verify by one-time code
          verificationLevel: t.Optional(t.String()),
          // "true" to save as an unsent draft instead of sending now
          draft: t.Optional(t.String()),
          // a note to signers, shown in each signing email
          message: t.Optional(t.String({ maxLength: MESSAGE_MAX_LENGTH })),
          // days until an unsigned request expires ("0" for never)
          expiresInDays: t.Optional(t.Union([t.String(), t.Number()])),
        }),
      },
    )
    // send a draft the signed-in owner owns, returning each signer's link
    .post(
      "/api/documents/:id/send",
      async ({ params, session, body, set }) => {
        if (!session) {
          set.status = 401;
          return { ok: false };
        }
        const result = await sendOwnedDraft(
          db,
          params.id,
          session.sub,
          (session.workspaces ?? []).map((w) => w.id),
          {
            senderName: session.name,
            message: body?.message,
            expiresInDays: parseExpiryDays(body?.expiresInDays),
          },
        );
        if (!result) {
          set.status = 404;
          return { ok: false };
        }
        const notices = sendNotices(result.signers, session.email);
        for (const s of notices.email) {
          await sendSigningLink(params.id, {
            to: s.email,
            signerName: s.name,
            documentName: result.documentName,
            signUrl: `${appBaseUrl}/sign/${s.signToken}`,
          });
        }
        return {
          ok: true,
          // the sender is a signer whose turn it is: the app opens signing now
          signNow: notices.senderSignsNow,
          signers: result.signers.map((s) => ({
            name: s.name,
            signUrl: `${appBaseUrl}/sign/${s.signToken}`,
          })),
        };
      },
      {
        body: t.Optional(
          t.Object({
            message: t.Optional(t.String({ maxLength: MESSAGE_MAX_LENGTH })),
            expiresInDays: t.Optional(t.Union([t.String(), t.Number()])),
          }),
        ),
      },
    )
    // start a new version of a document from a new file: the current version
    // is voided if it is still out for signature (a completed one stays sealed)
    // and a linked draft keeps its signers and layout for review before sending
    .post(
      "/api/documents/:id/revise",
      async ({ params, session, body, set }) => {
        if (!session) {
          set.status = 401;
          return { ok: false, error: "unauthorized" };
        }
        let pdf: Uint8Array;
        try {
          pdf = await ensurePdf(
            new Uint8Array(await body.file.arrayBuffer()),
            body.file.name,
          );
        } catch (e) {
          if (e instanceof UnsupportedUploadError) {
            set.status = 415;
            return { ok: false, error: "unsupported_format" };
          }
          throw e;
        }
        const pending = await pendingCancellation(db, params.id);
        const result = await reviseOwnedDocument(db, {
          id: params.id,
          ownerId: session.sub,
          workspaceIds: (session.workspaces ?? []).map((w) => w.id),
          pdf,
        });
        if (!result.ok) {
          set.status = result.error === "not_found" ? 404 : 409;
          return result;
        }
        if (result.voidedPrevious) notifyCanceled(pending, "withdrawn");
        set.status = 201;
        return {
          ok: true,
          draftId: result.draft.id,
          voidedPrevious: result.voidedPrevious,
        };
      },
      { body: t.Object({ file: UPLOAD_FILE }) },
    )
    // full status + history for a document the signed-in owner owns
    .get("/api/documents/:id", async ({ params, session, set }) => {
      if (!session) {
        set.status = 401;
        return { error: "unauthorized" };
      }
      const detail = await getDocumentDetailForOwner(
        db,
        params.id,
        session.sub,
        (session.workspaces ?? []).map((w) => w.id),
      );
      if (!detail) {
        set.status = 404;
        return { error: "not_found" };
      }
      // sensitive values appear only masked; the full value takes a reveal
      const sensitiveFields = await sensitiveFieldSummaries(db, params.id);
      return {
        ...detail,
        sensitive: sensitiveFields.length > 0,
        sensitiveFields,
      };
    })
    // reveal one sensitive value to a workspace member, recorded in the ledger
    .post(
      "/api/documents/:id/fields/:fieldId/reveal",
      async ({ params, session, set }) => {
        if (!session) {
          set.status = 401;
          return { ok: false, error: "unauthorized" };
        }
        const result = await revealSensitiveField(
          db,
          params.id,
          params.fieldId,
          viewerOf(session),
        );
        set.headers["cache-control"] = "no-store";
        if (!result.ok) {
          set.status = result.error === "not_found" ? 404 : 403;
          return result;
        }
        return result;
      },
    )
    // the document file (signed if sealed, else the original) for the owner, so
    // a sender can open any document from their history at any stage
    .get("/api/documents/:id/file", async ({ params, session, set, query }) => {
      if (!session) {
        set.status = 401;
        return { error: "unauthorized" };
      }
      const file = await getDocumentFileForOwner(
        db,
        params.id,
        session.sub,
        (session.workspaces ?? []).map((w) => w.id),
      );
      if (!file) {
        set.status = 404;
        return { error: "not_found" };
      }
      // the sealed copy of a sensitive document carries the value: only an
      // authorized member may download it, and each download is recorded
      if (file.signed && (await hasSensitiveFields(db, params.id))) {
        const sealed = await downloadSealedSensitive(
          db,
          params.id,
          viewerOf(session),
        );
        if (!sealed.ok) {
          set.status = sealed.error === "not_found" ? 404 : 403;
          return { error: sealed.error };
        }
        set.headers["cache-control"] = "no-store";
        return pdfResponse(
          sealed.bytes,
          pdfFileName(file.name),
          query.disposition === "inline" ? "inline" : "attachment",
        );
      }
      // Default to a download; an embedded in-app viewer requests ?disposition=inline
      return pdfResponse(
        file.bytes,
        pdfFileName(file.name),
        query.disposition === "inline" ? "inline" : "attachment",
      );
    })
    // in-app signing for a signed-in user who is also a signer on this document:
    // resolve their signer by email and reuse the token-based signing flow, so
    // the sender can sign their own document without the emailed capability link
    .get("/api/documents/:id/sign-as-me", async ({ params, session, set }) => {
      if (!session) {
        set.status = 401;
        return { error: "unauthorized" };
      }
      const token = await resolveMySignToken(db, params.id, session.email);
      if (!token) {
        set.status = 404;
        return { error: "not_found" };
      }
      const data = await getSignerFillData(db, token);
      if (!data) {
        set.status = 404;
        return { error: "not_found" };
      }
      return data;
    })
    .post(
      "/api/documents/:id/sign-as-me",
      async ({ params, session, body, headers, server, request, set }) => {
        if (!session) {
          set.status = 401;
          return { ok: false, error: "unauthorized" };
        }
        const token = await resolveMySignToken(db, params.id, session.email);
        if (!token) {
          set.status = 404;
          return { ok: false, error: "not_found" };
        }
        const result = await signByToken(db, signer, token, body?.signature, {
          signatureImage: body?.signatureImage ?? null,
          signatureFont: body?.signatureFont ?? null,
          textValues: body?.textValues ?? {},
          consent: body?.consent ?? false,
          // the owner is authenticated here, so their identity is already
          // assured; the email one-time-code gate does not apply
          identityAssured: true,
          actor: actorFromHeaders(headers, server?.requestIP(request)?.address),
        });
        if (!result.ok) {
          set.status = signErrorStatus(result.error);
          return {
            ok: false,
            error: result.error,
            ...(result.fields ? { fields: result.fields } : {}),
          };
        }
        void notifyAfterSign(result);
        return { ok: true, completed: result.completed };
      },
      {
        body: t.Optional(
          t.Object({
            signature: t.Optional(t.String()),
            signatureImage: t.Optional(t.Union([t.String(), t.Null()])),
            signatureFont: t.Optional(t.Union([t.String(), t.Null()])),
            textValues: t.Optional(t.Record(t.String(), t.String())),
            consent: t.Optional(t.Boolean()),
          }),
        ),
      },
    )
    .post(
      "/api/documents/:id/sign-as-me/decline",
      async ({ params, session, body, set }) => {
        if (!session) {
          set.status = 401;
          return { ok: false, error: "unauthorized" };
        }
        const token = await resolveMySignToken(db, params.id, session.email);
        if (!token) {
          set.status = 404;
          return { ok: false, error: "not_found" };
        }
        const result = await declineByToken(db, token, body?.reason);
        if (!result.ok) {
          set.status = result.error === "not_found" ? 404 : 409;
          return { ok: false, error: result.error };
        }
        notifyAfterDecline(result, body?.reason ?? null);
        return { ok: true };
      },
      { body: t.Optional(t.Object({ reason: t.Optional(t.String()) })) },
    )
    // the signed-in user's saved signature, reused across their documents and devices
    .get("/api/me/signature", async ({ session, set }) => {
      if (!session) {
        set.status = 401;
        return { error: "unauthorized" };
      }
      return { signature: await getUserSignature(db, session.sub) };
    })
    .put(
      "/api/me/signature",
      async ({ session, body, set }) => {
        if (!session) {
          set.status = 401;
          return { ok: false, error: "unauthorized" };
        }
        await saveUserSignature(db, session.sub, {
          typedName: body.typedName ?? null,
          image: body.image ?? null,
          mode: body.mode,
          font: body.font ?? null,
        });
        return { ok: true };
      },
      {
        body: t.Object({
          typedName: t.Optional(t.Union([t.String(), t.Null()])),
          image: t.Optional(t.Union([t.String(), t.Null()])),
          mode: t.String(),
          font: t.Optional(t.Union([t.String(), t.Null()])),
        }),
      },
    )
    // the Certificate of Completion PDF for a completed document (owner-scoped)
    .get("/api/documents/:id/certificate", async ({ params, session, set }) => {
      if (!session) {
        set.status = 401;
        return { error: "unauthorized" };
      }
      const pdf = await buildCertificateForOwner(
        db,
        params.id,
        session.sub,
        (session.workspaces ?? []).map((w) => w.id),
      );
      if (!pdf) {
        set.status = 404;
        return { error: "not_found" };
      }
      return pdfResponse(
        pdf,
        pdfFileName((await documentName(db, params.id)) ?? "", "certificate"),
      );
    })
    // resend the signing reminder to pending signers (owner-scoped)
    .post(
      "/api/documents/:id/remind",
      async ({ params, body, session, set }) => {
        if (!session) {
          set.status = 401;
          return { ok: false };
        }
        const signerId =
          body && typeof body === "object" && "signerId" in body
            ? String((body as { signerId: unknown }).signerId)
            : undefined;
        const result = await remindOwnedDocument(
          db,
          params.id,
          session.sub,
          (session.workspaces ?? []).map((w) => w.id),
          signerId,
        );
        if (!result) {
          set.status = 404;
          return { ok: false };
        }
        for (const s of result.signers) {
          void sendSigningLink(params.id, {
            to: s.email,
            signerName: s.name,
            documentName: result.documentName,
            signUrl: `${appBaseUrl}/sign/${s.signToken}`,
            kind: "reminder",
          });
        }
        return { ok: true, reminded: result.signers.length };
      },
    )
    // correct a still-pending signer on a sent document (owner-scoped): fix a
    // name or reassign the email. Changing the email rotates the signing link
    // and re-sends it; signed or declined signers cannot be changed
    .post(
      "/api/documents/:id/signers/:signerId",
      async ({ params, body, session, set }) => {
        if (!session) {
          set.status = 401;
          return { ok: false };
        }
        const input =
          body && typeof body === "object"
            ? (body as { name?: unknown; email?: unknown })
            : {};
        // who holds a live link now, to tell an old address its link died
        const before = await pendingCancellation(db, params.id);
        const result = await correctOwnedSigner(
          db,
          params.id,
          session.sub,
          (session.workspaces ?? []).map((w) => w.id),
          params.signerId,
          {
            name: typeof input.name === "string" ? input.name : undefined,
            email:
              input.email === null
                ? null
                : typeof input.email === "string"
                  ? input.email
                  : undefined,
          },
        );
        if (!result) {
          set.status = 404;
          return { ok: false };
        }
        // a link moved to a new address: the old one is dead, so say so
        const previous = result.reissued
          ? before.recipients.find((r) => r.signerId === result.id)
          : undefined;
        if (
          previous &&
          previous.email.toLowerCase() !== (result.email ?? "").toLowerCase()
        ) {
          void sendCancellationEmail({
            to: previous.email,
            signerName: previous.name,
            documentName: before.documentName,
            reason: "removed",
            sender: before.sender,
          });
        }
        // a reissued link invalidates the old email, so send the fresh one
        if (result.reissued && result.email) {
          void sendSigningLink(params.id, {
            to: result.email,
            signerName: result.name,
            documentName: result.documentName,
            signUrl: `${appBaseUrl}/sign/${result.signToken}`,
          });
        }
        return {
          ok: true,
          signer: {
            id: result.id,
            name: result.name,
            email: result.email,
            reissued: result.reissued,
          },
        };
      },
    )
    // add a signer (owner-scoped): to a draft, or as a late approver on a sent
    // document (in which case they are emailed their signing link)
    .post(
      "/api/documents/:id/signers",
      async ({ params, body, session, set }) => {
        if (!session) {
          set.status = 401;
          return { ok: false };
        }
        const workspaceIds = (session.workspaces ?? []).map((w) => w.id);
        const input = { name: body.name, email: body.email };
        const draftAdded = await addSignerForOwner(
          db,
          params.id,
          session.sub,
          workspaceIds,
          input,
        );
        if (draftAdded) return { ok: true, signer: draftAdded };

        const sentAdded = await addSignerToSentDocument(
          db,
          params.id,
          session.sub,
          workspaceIds,
          input,
        );
        if (!sentAdded) {
          set.status = 400;
          return { ok: false };
        }
        if (sentAdded.email) {
          void sendSigningLink(params.id, {
            to: sentAdded.email,
            signerName: sentAdded.name,
            documentName: sentAdded.documentName,
            signUrl: `${appBaseUrl}/sign/${sentAdded.signToken}`,
          });
        }
        return { ok: true, signer: sentAdded };
      },
      { body: t.Object({ name: t.String(), email: t.Optional(t.String()) }) },
    )
    // edit a signer on a draft the owner owns (owner-scoped, draft only)
    .patch(
      "/api/documents/:id/signers/:signerId",
      async ({ params, body, session, set }) => {
        if (!session) {
          set.status = 401;
          return { ok: false };
        }
        const ok = await updateSignerForOwner(
          db,
          params.id,
          session.sub,
          (session.workspaces ?? []).map((w) => w.id),
          params.signerId,
          { name: body.name, email: body.email },
        );
        if (!ok) {
          set.status = 400;
          return { ok: false };
        }
        return { ok: true };
      },
      {
        body: t.Object({
          name: t.Optional(t.String()),
          email: t.Optional(t.String()),
        }),
      },
    )
    // remove a signer (owner-scoped): from a draft, or a still-pending signer
    // from a sent document. Never the last signer; signed signers are immutable
    .delete(
      "/api/documents/:id/signers/:signerId",
      async ({ params, session, set }) => {
        if (!session) {
          set.status = 401;
          return { ok: false };
        }
        const workspaceIds = (session.workspaces ?? []).map((w) => w.id);
        // read who holds a live link before the signer row is gone
        const before = await pendingCancellation(db, params.id);
        const ok =
          (await removeSignerForOwner(
            db,
            params.id,
            session.sub,
            workspaceIds,
            params.signerId,
          )) ||
          (await removePendingSignerFromSent(
            db,
            params.id,
            session.sub,
            workspaceIds,
            params.signerId,
          ));
        if (!ok) {
          set.status = 400;
          return { ok: false };
        }
        const removed = before.recipients.find(
          (r) => r.signerId === params.signerId,
        );
        if (removed) {
          void sendCancellationEmail({
            to: removed.email,
            signerName: removed.name,
            documentName: before.documentName,
            reason: "removed",
            sender: before.sender,
          });
        }
        return { ok: true };
      },
    )
    // editor data for a draft the signed-in owner owns
    .get("/api/documents/:id/editor", async ({ params, session, set }) => {
      if (!session) {
        set.status = 401;
        return { error: "unauthorized" };
      }
      const data = await getEditorDataForOwner(
        db,
        params.id,
        session.sub,
        (session.workspaces ?? []).map((w) => w.id),
      );
      if (!data) {
        set.status = 404;
        return { error: "not_found" };
      }
      return data;
    })
    // replace a draft's fields (signed-in owner)
    .put(
      "/api/documents/:id/fields",
      async ({ params, body, session, set }) => {
        if (!session) {
          set.status = 401;
          return { ok: false };
        }
        let fields: EditorField[] = [];
        try {
          fields = JSON.parse(body.fields) as EditorField[];
        } catch {
          set.status = 400;
          return { ok: false };
        }
        const ok = await saveFieldsForOwner(
          db,
          params.id,
          session.sub,
          (session.workspaces ?? []).map((w) => w.id),
          fields,
        );
        if (!ok) {
          set.status = 404;
          return { ok: false };
        }
        return { ok: true };
      },
      { body: t.Object({ fields: t.String() }) },
    )
    // rename a document the signed-in owner owns
    .patch(
      "/api/documents/:id",
      async ({ params, body, session, set }) => {
        if (!session) {
          set.status = 401;
          return { ok: false };
        }
        const name = await renameOwnedDocument(
          db,
          params.id,
          session.sub,
          (session.workspaces ?? []).map((w) => w.id),
          body.name,
        );
        if (!name) {
          set.status = 404;
          return { ok: false };
        }
        return { ok: true, name };
      },
      { body: t.Object({ name: t.String() }) },
    )
    // delete a document the signed-in owner owns (draft or sent)
    .delete("/api/documents/:id", async ({ params, session, set }) => {
      if (!session) {
        set.status = 401;
        return { ok: false };
      }
      // read who is waiting on it first: the delete removes the signers
      const pending = await pendingCancellation(db, params.id);
      const ok = await deleteOwnedDocument(
        db,
        params.id,
        session.sub,
        (session.workspaces ?? []).map((w) => w.id),
      );
      if (!ok) {
        set.status = 404;
        return { ok: false };
      }
      notifyCanceled(pending, "withdrawn");
      return { ok: true };
    })
    // create a draft for the field-placement editor (one or more signers)
    .post(
      "/api/drafts",
      async ({ body, session, set }) => {
        let pdf: Uint8Array;
        try {
          pdf = await ensurePdf(
            new Uint8Array(await body.file.arrayBuffer()),
            body.file.name,
          );
        } catch (e) {
          if (e instanceof UnsupportedUploadError) {
            set.status = 415;
            return { error: "unsupported_format" };
          }
          throw e;
        }
        const documentName = body.name || body.file.name || "Document";
        const signers = parseSignersField(body.signers).map((s) => ({
          name: s.name,
          email: s.email,
        }));
        if (signers.length === 0) {
          set.status = 400;
          return { error: "at_least_one_signer" };
        }
        const draft = await createDraft(db, {
          name: documentName,
          pdf,
          signers,
          signingMode:
            body.signingMode === "sequential" ? "sequential" : "parallel",
          verificationLevel:
            body.verificationLevel === "email_otp" ? "email_otp" : "none",
          ownerId: session?.sub,
          organizationId: session?.organizationId,
          ownerEmail: session?.email,
          ownerName: session?.name,
        });
        set.status = 201;
        return {
          id: draft.id,
          editUrl: `${baseUrl}/d/${draft.id}/edit`,
          manageToken: draft.manageToken,
        };
      },
      {
        body: t.Object({
          file: UPLOAD_FILE,
          name: t.Optional(t.String()),
          signers: SIGNERS_FIELD,
          signingMode: t.Optional(t.String()),
          verificationLevel: t.Optional(t.String()),
        }),
      },
    )
    // the field-placement editor
    // the field-placement editor opens from a POST carrying the manage token in
    // the body, so the token never sits in a URL; a plain visit asks for it
    .get("/d/:id/edit", ({ params }) => html(editorTokenPage(params.id)))
    .post(
      "/d/:id/edit",
      async ({ params, body }) => {
        const token = body.token ?? "";
        const data = await getEditorData(db, params.id, token);
        if (!data) return html(notFoundPage());
        return html(editorPage(data, token));
      },
      { body: t.Object({ token: t.Optional(t.String()) }) },
    )
    // save the editor's field set
    .post(
      "/d/:id/fields",
      async ({ params, headers, body, set }) => {
        const ok = await saveFields(
          db,
          params.id,
          manageTokenOf(headers),
          body.fields,
        );
        if (!ok) {
          set.status = 404;
          return { ok: false };
        }
        return { ok: true };
      },
      {
        body: t.Object({
          fields: t.Array(
            t.Object({
              signerId: t.Union([t.String(), t.Null()]),
              type: t.String(),
              page: t.Integer(),
              x: t.Number(),
              y: t.Number(),
              width: t.Number(),
              height: t.Number(),
              dateFormat: t.Optional(t.Union([t.String(), t.Null()])),
              color: t.Optional(t.Union([t.String(), t.Null()])),
            }),
          ),
        }),
      },
    )
    // send a draft: mark sent and email each signer their link
    .post("/d/:id/send", async ({ params, headers, set }) => {
      const result = await sendDraft(db, params.id, manageTokenOf(headers));
      if (!result) {
        set.status = 404;
        return { ok: false };
      }
      const signers = result.signers.map((s) => {
        const signUrl = `${appBaseUrl}/sign/${s.signToken}`;
        // in sequential mode only the active (first) signer is emailed now
        if (s.email && s.active) {
          void sendSigningLink(params.id, {
            to: s.email,
            signerName: s.name,
            documentName: result.documentName,
            signUrl,
          });
        }
        return { name: s.name, signUrl, active: s.active };
      });
      return { ok: true, signers };
    })
    // add a signer to a draft (draft only)
    .post(
      "/d/:id/signers",
      async ({ params, headers, body, set }) => {
        const added = await addSignerToDraft(
          db,
          params.id,
          manageTokenOf(headers),
          {
            name: body.name,
            email: body.email,
          },
        );
        if (!added) {
          set.status = 400;
          return { ok: false, error: "not_a_draft_or_invalid" };
        }
        return { ok: true, signer: added };
      },
      { body: t.Object({ name: t.String(), email: t.Optional(t.String()) }) },
    )
    // update a draft signer's name/email (draft only)
    .patch(
      "/d/:id/signers/:signerId",
      async ({ params, headers, body, set }) => {
        const ok = await updateDraftSigner(
          db,
          params.id,
          manageTokenOf(headers),
          params.signerId,
          { name: body.name, email: body.email },
        );
        if (!ok) {
          set.status = 400;
          return { ok: false, error: "not_a_draft_or_not_found" };
        }
        return { ok: true };
      },
      {
        body: t.Object({
          name: t.Optional(t.String()),
          email: t.Optional(t.String()),
        }),
      },
    )
    // remove a signer from a draft (draft only, never the last one)
    .delete("/d/:id/signers/:signerId", async ({ params, headers, set }) => {
      const ok = await removeSignerFromDraft(
        db,
        params.id,
        manageTokenOf(headers),
        params.signerId,
      );
      if (!ok) {
        set.status = 400;
        return { ok: false, error: "not_a_draft_or_last_signer" };
      }
      return { ok: true };
    })
    // save the draft's document + field layout as a reusable template
    .post("/d/:id/template", async ({ params, headers, set }) => {
      const result = await saveTemplateFromDraft(
        db,
        params.id,
        manageTokenOf(headers),
      );
      if (!result) {
        set.status = 400;
        return { ok: false, error: "sign_in_required" };
      }
      return { ok: true, id: result.id };
    })
    // signer fill data as JSON, for the native signer page on the app origin
    .get("/api/sign/:token", async ({ params, headers, set }) => {
      const access = await verifySignerAccess(
        db,
        params.token,
        headers["x-signet-access-code"],
      );
      if (access === "not_found") {
        set.status = 404;
        return { error: "not_found" };
      }
      if (access === "locked") {
        set.status = 401;
        return { locked: true };
      }
      // identity assurance: a protected signer must verify by one-time code
      // before any fill data is revealed
      const ver = await verificationStateFor(db, params.token);
      if (ver?.required && !ver.verified) {
        await ensureSignerOtp(db, params.token);
        set.status = 403;
        return { verify: true, email: ver.maskedEmail };
      }
      const data = await getSignerFillData(db, params.token);
      if (!data) {
        set.status = 404;
        return { error: "not_found" };
      }
      return data;
    })
    // request (or resend) a verification code for the native signer page
    .post("/api/sign/:token/otp/request", async ({ params, set }) => {
      const result = await resendSignerOtp(db, params.token);
      if (!result.ok) {
        set.status = result.error === "not_found" ? 404 : 409;
        return { ok: false, error: result.error };
      }
      return { ok: true, email: result.maskedEmail };
    })
    // verify a submitted code for the native signer page
    .post(
      "/api/sign/:token/otp/verify",
      async ({ params, body, set }) => {
        const result = await verifySignerOtp(
          db,
          params.token,
          body?.code ?? "",
        );
        if (!result.ok) {
          set.status =
            result.error === "not_found"
              ? 404
              : result.error === "invalid_code"
                ? 401
                : 409;
          return { ok: false, error: result.error };
        }
        return { ok: true };
      },
      { body: t.Optional(t.Object({ code: t.Optional(t.String()) })) },
    )
    // signer-facing fill overlay
    .get("/sign/:token", async ({ params }) => {
      if ((await verifySignerAccess(db, params.token)) === "locked")
        return html(notFoundPage());
      // identity assurance: show the one-time-code screen until verified
      const ver = await verificationStateFor(db, params.token);
      if (ver?.required && !ver.verified) {
        const issued = await ensureSignerOtp(db, params.token);
        return html(
          signerOtpPage({
            token: params.token,
            maskedEmail: issued.maskedEmail ?? ver.maskedEmail,
          }),
        );
      }
      const data = await getSignerFillData(db, params.token);
      if (!data) return html(notFoundPage());
      return html(signerFillPage(data, params.token));
    })
    // resend a verification code from the no-JS signer page, then return to it
    .post("/sign/:token/otp/request", async ({ params }) => {
      await resendSignerOtp(db, params.token);
      return seeOther(`/sign/${encodeURIComponent(params.token)}`);
    })
    // verify a code from the no-JS signer page: continue on success, else re-ask
    .post(
      "/sign/:token/otp/verify",
      async ({ params, body }) => {
        const result = await verifySignerOtp(
          db,
          params.token,
          body?.code ?? "",
        );
        if (result.ok)
          return seeOther(`/sign/${encodeURIComponent(params.token)}`);
        const ver = await verificationStateFor(db, params.token);
        return html(
          signerOtpPage({
            token: params.token,
            maskedEmail: ver?.maskedEmail ?? null,
            error: otpErrorMessage(result.error),
          }),
        );
      },
      { body: t.Optional(t.Object({ code: t.Optional(t.String()) })) },
    )
    // signer applies their signature (typed name, drawn image, text fields)
    .post(
      "/sign/:token",
      async ({ params, body, headers, server, request, set }) => {
        const result = await signByToken(
          db,
          signer,
          params.token,
          body?.signature,
          {
            signatureImage: body?.signatureImage ?? null,
            signatureFont: body?.signatureFont ?? null,
            textValues: body?.textValues ?? {},
            consent: body?.consent ?? false,
            accessCode: body?.accessCode ?? undefined,
            actor: actorFromHeaders(
              headers,
              server?.requestIP(request)?.address,
            ),
          },
        );
        if (!result.ok) {
          set.status = signErrorStatus(result.error);
          return {
            ok: false,
            error: result.error,
            ...(result.fields ? { fields: result.fields } : {}),
          };
        }
        void notifyAfterSign(result);
        return { ok: true, completed: result.completed };
      },
      {
        body: t.Optional(
          t.Object({
            signature: t.Optional(t.String()),
            signatureImage: t.Optional(t.Union([t.String(), t.Null()])),
            signatureFont: t.Optional(t.Union([t.String(), t.Null()])),
            textValues: t.Optional(t.Record(t.String(), t.String())),
            consent: t.Optional(t.Boolean()),
            accessCode: t.Optional(t.String()),
          }),
        ),
      },
    )
    // a signer declines to sign, voiding the document for everyone
    .post(
      "/sign/:token/decline",
      async ({ params, body, set }) => {
        const result = await declineByToken(
          db,
          params.token,
          body?.reason,
          body?.accessCode,
        );
        if (!result.ok) {
          set.status =
            result.error === "not_found"
              ? 404
              : result.error === "locked"
                ? 401
                : 409;
          return { ok: false, error: result.error };
        }
        notifyAfterDecline(result, body?.reason ?? null);
        return { ok: true };
      },
      {
        body: t.Optional(
          t.Object({
            reason: t.Optional(t.String()),
            accessCode: t.Optional(t.String()),
          }),
        ),
      },
    )
    // signer downloads their signed copy
    .get("/sign/:token/download", async ({ params, set }) => {
      // a sensitive document is never served on the link alone
      if (await signerDownloadNeedsCode(db, params.token)) {
        set.status = 403;
        return { error: "code_required" };
      }
      const signed = await getSignedPdfForSignToken(db, params.token);
      if (!signed) {
        set.status = 404;
        return { error: "not_available" };
      }
      return pdfResponse(
        signed,
        pdfFileName((await documentNameForSignToken(db, params.token)) ?? ""),
      );
    })
    // email a signer a one-time code that unlocks one download of their signed
    // copy of a sensitive document
    .post("/api/sign/:token/download/code", async ({ params, set }) => {
      const result = await issueDownloadCode(db, params.token);
      if (!result.ok) {
        set.status = result.error === "not_found" ? 404 : 409;
        return { ok: false, error: result.error };
      }
      return { ok: true, email: result.maskedEmail };
    })
    // exchange that code for the signed copy (the code is in the body, never
    // the URL); each download is recorded in the ledger
    .post(
      "/api/sign/:token/download",
      async ({ params, body, set }) => {
        const result = await downloadWithCode(
          db,
          params.token,
          body?.code ?? "",
        );
        if (!result.ok) {
          set.status =
            result.error === "not_found"
              ? 404
              : result.error === "invalid_code"
                ? 401
                : 409;
          return { ok: false, error: result.error };
        }
        set.headers["cache-control"] = "no-store";
        return pdfResponse(result.bytes, pdfFileName(result.documentName));
      },
      { body: t.Optional(t.Object({ code: t.Optional(t.String()) })) },
    )
    // a signer downloads the Certificate of Completion for their document
    .get("/sign/:token/certificate", async ({ params, set }) => {
      const pdf = await buildCertificateForToken(db, params.token);
      if (!pdf) {
        set.status = 404;
        return { error: "not_available" };
      }
      return pdfResponse(
        pdf,
        pdfFileName(
          (await documentNameForSignToken(db, params.token)) ?? "",
          "certificate",
        ),
      );
    })
    // sender status (manage token)
    .get("/d/:id", async ({ params, headers, set }) => {
      const status = await getStatus(db, params.id, manageTokenOf(headers));
      if (!status) {
        set.status = 404;
        return html(notFoundPage());
      }
      return status;
    })
    // sender downloads the signed document
    .get("/d/:id/signed", async ({ params, headers, set }) => {
      // a sensitive document is downloaded only by a signed-in member
      if (await hasSensitiveFields(db, params.id)) {
        set.status = 403;
        return { error: "sign_in_required" };
      }
      const signed = await getSignedPdf(db, params.id, manageTokenOf(headers));
      if (!signed) {
        set.status = 404;
        return { error: "not_available" };
      }
      return pdfResponse(
        signed,
        pdfFileName((await documentName(db, params.id)) ?? ""),
      );
    })
    // sender voids the request
    .post("/d/:id/void", async ({ params, headers, set }) => {
      const pending = await pendingCancellation(db, params.id);
      const ok = await voidDocument(db, params.id, manageTokenOf(headers));
      if (!ok) {
        set.status = 404;
        return { ok: false };
      }
      notifyCanceled(pending, "withdrawn");
      return { ok: true };
    });

  if (authEnabled) {
    app
      // the dashboard: documents (scoped to the active workspace) and templates
      .get("/dashboard", async ({ session, set }) => {
        if (!session) {
          set.status = 302;
          set.headers.location = "/login";
          return null;
        }
        const [docs, templates] = await Promise.all([
          listWorkspaceDocuments(db, session.sub, session.organizationId),
          listTemplates(db, session.sub),
        ]);
        return html(
          dashboardPage(session.email, docs, templates, {
            workspaces: session.workspaces ?? [],
            activeId: session.organizationId,
          }),
        );
      })
      // switch the active workspace (must be one the sender belongs to)
      .post(
        "/workspace/switch",
        async ({ session, body, cookie, set }) => {
          if (!session || !authConfig) {
            set.status = 401;
            return { ok: false };
          }
          const member = (session.workspaces ?? []).some(
            (w) => w.id === body.workspaceId,
          );
          if (!member) {
            set.status = 400;
            return { ok: false, error: "not_a_member" };
          }
          const token = await signSession(
            { ...session, organizationId: body.workspaceId },
            authConfig.sessionSecret,
          );
          cookie[SESSION_COOKIE]?.set({
            value: token,
            httpOnly: true,
            secure: secureCookies,
            sameSite: "lax",
            path: "/",
            maxAge: SESSION_MAX_AGE,
          });
          set.status = 302;
          set.headers.location = "/dashboard";
          return null;
        },
        { body: t.Object({ workspaceId: t.String() }) },
      )
      // download a signed document, authorized by ownership or workspace membership
      .get("/dashboard/d/:id/signed", async ({ session, params, set }) => {
        if (!session) {
          set.status = 302;
          set.headers.location = "/login";
          return null;
        }
        if (await hasSensitiveFields(db, params.id)) {
          const sealed = await downloadSealedSensitive(
            db,
            params.id,
            viewerOf(session),
          );
          if (!sealed.ok) {
            set.status = sealed.error === "not_found" ? 404 : 403;
            return { error: sealed.error };
          }
          set.headers["cache-control"] = "no-store";
          return pdfResponse(
            sealed.bytes,
            pdfFileName((await documentName(db, params.id)) ?? ""),
          );
        }
        const signed = await getSignedPdfForMember(
          db,
          params.id,
          session.sub,
          (session.workspaces ?? []).map((w) => w.id),
        );
        if (!signed) {
          set.status = 404;
          return { error: "not_available" };
        }
        return pdfResponse(
          signed,
          pdfFileName((await documentName(db, params.id)) ?? ""),
        );
      })
      // start a new draft from one of the owner's templates
      .post(
        "/api/drafts/from-template",
        async ({ session, body, set }) => {
          if (!session) {
            set.status = 401;
            return { ok: false };
          }
          let signers: { name: string; email?: string }[] = [];
          try {
            signers = (
              JSON.parse(body.signers) as { name?: string; email?: string }[]
            )
              .filter((s) => s.name?.trim())
              .map((s) => ({
                name: s.name as string,
                email: s.email || undefined,
              }));
          } catch {
            signers = [];
          }
          if (signers.length === 0) {
            set.status = 400;
            return { ok: false, error: "at_least_one_signer" };
          }
          const result = await createDraftFromTemplate(
            db,
            body.templateId,
            session.sub,
            signers,
            session.email,
            session.organizationId,
          );
          if (!result.ok) {
            set.status = result.error === "not_found" ? 404 : 400;
            return { ok: false, error: result.error };
          }
          const { draft } = result;
          return {
            ok: true,
            draftId: draft.id,
            editUrl: `${appBaseUrl}/documents/${draft.id}/edit`,
          };
        },
        {
          body: t.Object({
            templateId: t.String(),
            signers: t.String(),
          }),
        },
      )
      // list the signed-in owner's reusable templates
      .get("/api/templates", async ({ session, set }) => {
        if (!session) {
          set.status = 401;
          return { error: "unauthorized" };
        }
        return listTemplates(db, session.sub);
      })
      // managed API keys. Only an interactive session can list, issue or
      // revoke keys, so a leaked key cannot mint more keys or lock out others
      .get("/api/keys", async ({ session, set }) => {
        if (!session) {
          set.status = 401;
          return { error: "unauthorized" };
        }
        if (session.apiKeyId) {
          set.status = 403;
          return { error: "interactive_session_required" };
        }
        return { keys: await listApiKeys(db, session.sub) };
      })
      .post(
        "/api/keys",
        async ({ session, body, set }) => {
          if (!session) {
            set.status = 401;
            return { ok: false, error: "unauthorized" };
          }
          if (session.apiKeyId) {
            set.status = 403;
            return { ok: false, error: "interactive_session_required" };
          }
          const result = await createApiKey(
            db,
            {
              sub: session.sub,
              email: session.email,
              organizationId: session.organizationId,
            },
            body.name,
          );
          if (!result.ok) {
            set.status = 400;
            return result;
          }
          set.status = 201;
          return result;
        },
        { body: t.Object({ name: t.String() }) },
      )
      .delete("/api/keys/:id", async ({ params, session, set }) => {
        if (!session) {
          set.status = 401;
          return { ok: false, error: "unauthorized" };
        }
        if (session.apiKeyId) {
          set.status = 403;
          return { ok: false, error: "interactive_session_required" };
        }
        const ok = await revokeApiKey(db, session.sub, params.id);
        if (!ok) {
          set.status = 404;
          return { ok: false, error: "not_found" };
        }
        return { ok: true };
      })
      // send one template to many recipients: each row becomes its own sent
      // document, its signers filling the template's roles in order
      .post(
        "/api/templates/:id/bulk-send",
        async ({ params, session, body, set }) => {
          if (!session) {
            set.status = 401;
            return { ok: false, error: "unauthorized" };
          }
          const result = await bulkSendFromTemplate(db, {
            templateId: params.id,
            ownerId: session.sub,
            ownerEmail: session.email,
            senderName: session.name,
            message: body.message,
            organizationId: session.organizationId,
            workspaceIds: (session.workspaces ?? []).map((w) => w.id),
            rows: body.rows,
          });
          if (!result.ok) {
            set.status = result.error === "not_found" ? 404 : 400;
            return result;
          }
          for (const doc of result.sent) {
            for (const s of doc.signers) {
              if (!s.active || !s.email) continue;
              await sendSigningLink(doc.documentId, {
                to: s.email,
                signerName: s.name,
                documentName: doc.documentName,
                signUrl: `${appBaseUrl}/sign/${s.signToken}`,
              });
            }
          }
          return {
            ok: true,
            sent: result.sent.map((doc) => ({
              index: doc.index,
              documentId: doc.documentId,
              signers: doc.signers.map((s) => ({
                name: s.name,
                signUrl: `${appBaseUrl}/sign/${s.signToken}`,
              })),
            })),
            failed: result.failed,
          };
        },
        {
          body: t.Object({
            rows: t.Array(
              t.Array(t.Object({ name: t.String(), email: t.String() }), {
                minItems: 1,
              }),
              { maxItems: BULK_SEND_MAX },
            ),
            message: t.Optional(t.String({ maxLength: MESSAGE_MAX_LENGTH })),
          }),
        },
      )
      // create (and by default send) one document from a template, with an
      // optional cover document before it the sender may countersign; signing
      // links are emailed, never returned
      .post(
        "/api/templates/:id/send",
        async ({ params, session, body, headers, set }) => {
          if (!session) {
            set.status = 401;
            return { ok: false, error: "unauthorized" };
          }
          // an integration may send an idempotency key, so a retried send
          // returns the document its first request created
          const presentedKey = headers["idempotency-key"]?.trim();
          const idempotency =
            presentedKey !== undefined &&
            session.integration &&
            session.organizationId
              ? {
                  integration: session.integration,
                  organizationId: session.organizationId,
                  key: presentedKey,
                }
              : null;
          if (idempotency && !isValidIdempotencyKey(idempotency.key)) {
            set.status = 400;
            return { ok: false, error: "invalid_idempotency_key" };
          }
          const claim = idempotency
            ? await claimIdempotencyKey(db, idempotency)
            : null;
          if (claim?.kind === "in_progress") {
            set.status = 409;
            set.headers["retry-after"] = "30";
            return { ok: false, error: "idempotency_in_progress" };
          }
          if (claim?.kind === "replay") {
            return {
              ok: true,
              documentId: claim.documentId,
              status: claim.status === "draft" ? "draft" : "sent",
              documentUrl: `${appBaseUrl}/documents/${claim.documentId}`,
              replayed: true,
            };
          }
          const reservationId =
            claim?.kind === "new" ? claim.reservationId : null;
          let result: Awaited<ReturnType<typeof sendTemplate>>;
          try {
            result = await sendTemplate(db, {
              templateId: params.id,
              ownerId: session.sub,
              ownerEmail: session.email,
              ownerName: session.name,
              organizationId: session.organizationId,
              workspaceIds: (session.workspaces ?? []).map((w) => w.id),
              signers: body.signers,
              name: body.name,
              message: body.message,
              verification: body.verification,
              cover: body.cover,
              countersign: body.countersign,
              draft: body.draft,
            });
          } catch (err) {
            if (reservationId) await releaseIdempotencyKey(db, reservationId);
            throw err;
          }
          if (!result.ok) {
            if (reservationId) await releaseIdempotencyKey(db, reservationId);
            set.status = result.error === "not_found" ? 404 : 400;
            return result;
          }
          if (reservationId)
            await bindIdempotencyKey(db, reservationId, result.documentId);
          for (const s of result.sent?.signers ?? []) {
            if (!s.active || !s.email) continue;
            await sendSigningLink(result.documentId, {
              to: s.email,
              signerName: s.name,
              documentName: result.sent?.documentName ?? "",
              signUrl: `${appBaseUrl}/sign/${s.signToken}`,
            });
          }
          set.status = 201;
          return {
            ok: true,
            documentId: result.documentId,
            status: result.status,
            documentUrl: `${appBaseUrl}/documents/${result.documentId}`,
            replayed: false,
          };
        },
        {
          body: t.Object({
            signers: t.Array(
              t.Object({ name: t.String(), email: t.String() }),
              { minItems: 1, maxItems: 20 },
            ),
            name: t.Optional(t.String({ maxLength: 200 })),
            message: t.Optional(t.String({ maxLength: MESSAGE_MAX_LENGTH })),
            verification: t.Optional(
              t.Union([t.Literal("none"), t.Literal("email_otp")]),
            ),
            cover: t.Optional(
              t.Object({ title: t.String(), text: t.String() }),
            ),
            // the sender countersigns the cover last, under this label
            countersign: t.Optional(
              t.Object({ label: t.String({ maxLength: 200 }) }),
            ),
            draft: t.Optional(t.Boolean()),
          }),
        },
      )
      // save a draft the owner owns as a reusable template
      .post("/api/documents/:id/template", async ({ params, session, set }) => {
        if (!session) {
          set.status = 401;
          return { ok: false };
        }
        const result = await saveTemplateFromOwnedDraft(
          db,
          params.id,
          session.sub,
          (session.workspaces ?? []).map((w) => w.id),
        );
        if (!result) {
          set.status = 404;
          return { ok: false };
        }
        return { ok: true, templateId: result.id };
      });
  }
}

app.listen(port);

console.info(`Signet listening on ${baseUrl}`);
if (signer.ephemeral) {
  console.warn(
    "signing with an ephemeral identity, signatures will show an unknown issuer",
  );
}

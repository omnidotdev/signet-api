/**
 * Who may see a sensitive value, and the record of every time they do.
 *
 * A sensitive field's value is shown only masked. The full value leaves Signet
 * in exactly two ways, each written to the document's provenance ledger:
 *
 * - a reveal by a member of the sender's workspace (the sender alone when the
 *   document has no workspace), from an interactive session, never an API key
 *   or a product integration
 * - the sealed PDF (it is the form, so it carries the value), downloaded by
 *   such a member, or by a signer who proves their identity with a fresh
 *   emailed one-time code for each download
 *
 * The sealed PDF of such a document is never attached to an email
 */

import { and, asc, eq } from "drizzle-orm";
import type { Db } from "../db/client.ts";
import { document, field, signer } from "../db/schema.ts";
import { sendOtpEmail } from "../email/otpEmail.ts";
import { loadPdf } from "../storage/pdfStore.ts";
import {
  appendProvenance,
  hasSensitiveFields,
  openSensitiveValue,
} from "./documentService.ts";
import {
  generateOtpCode,
  hashOtpCode,
  maskEmail,
  OTP_MAX_ATTEMPTS,
  OTP_TTL_MS,
  verifyOtpCode,
} from "./otp.ts";

/** The person asking, as resolved from their session */
export interface Viewer {
  sub: string;
  email: string;
  workspaceIds: string[];
  /** false for an API key or a product integration */
  interactive: boolean;
}

/**
 * Whether a viewer belongs to the document's workspace, or is its sender when
 * it has none. Stricter than the dashboard's access, which also lets a sender
 * who has left the workspace see what they sent
 */
const isAuthorized = (
  doc: { ownerId: string | null; organizationId: string | null },
  viewer: Viewer,
): boolean =>
  doc.organizationId
    ? viewer.workspaceIds.includes(doc.organizationId)
    : doc.ownerId !== null && doc.ownerId === viewer.sub;

export interface SensitiveFieldSummary {
  id: string;
  format: string | null;
  /** the name of the signer who fills it, null when unassigned */
  signer: string | null;
  /** the mask (last 4 digits shown), null until it is filled */
  masked: string | null;
}

/** The sensitive fields of a document, masked, for the sender's view */
export const sensitiveFieldSummaries = async (
  db: Db,
  documentId: string,
): Promise<SensitiveFieldSummary[]> => {
  const rows = await db
    .select({
      id: field.id,
      format: field.format,
      masked: field.value,
      page: field.page,
      y: field.y,
      signer: signer.name,
    })
    .from(field)
    .leftJoin(signer, eq(field.signerId, signer.id))
    .where(and(eq(field.documentId, documentId), eq(field.sensitive, true)))
    .orderBy(asc(field.page));
  return rows.map((r) => ({
    id: r.id,
    format: r.format,
    signer: r.signer ?? null,
    masked: r.masked || null,
  }));
};

export type RevealResult =
  | { ok: true; value: string }
  | { ok: false; error: "not_found" | "interactive_session_required" };

/**
 * Reveal a sensitive field's full value to an authorized viewer and record the
 * reveal (who, which field, when; never the value) in the provenance ledger
 */
export const revealSensitiveField = async (
  db: Db,
  documentId: string,
  fieldId: string,
  viewer: Viewer,
): Promise<RevealResult> => {
  const [row] = await db
    .select({
      ownerId: document.ownerId,
      organizationId: document.organizationId,
      id: field.id,
      format: field.format,
      sensitive: field.sensitive,
      valueEncrypted: field.valueEncrypted,
      valueKeyVersion: field.valueKeyVersion,
    })
    .from(field)
    .innerJoin(document, eq(field.documentId, document.id))
    .where(and(eq(field.id, fieldId), eq(field.documentId, documentId)));
  if (!row?.sensitive || !isAuthorized(row, viewer))
    return { ok: false, error: "not_found" };
  if (!viewer.interactive)
    return { ok: false, error: "interactive_session_required" };

  const value = openSensitiveValue(row);
  if (value === null) return { ok: false, error: "not_found" };

  await appendProvenance(db, documentId, {
    type: "field.revealed",
    data: {
      by: viewer.email || viewer.sub,
      field: row.id,
      format: row.format,
    },
  });
  return { ok: true, value };
};

export type SealedPdfAccess =
  | { ok: true; bytes: Uint8Array }
  | {
      ok: false;
      error: "not_found" | "interactive_session_required";
    };

/**
 * The sealed PDF of a document with sensitive fields, for an authorized viewer
 * from an interactive session; the download is recorded in the ledger
 */
export const downloadSealedSensitive = async (
  db: Db,
  documentId: string,
  viewer: Viewer,
): Promise<SealedPdfAccess> => {
  const [doc] = await db
    .select({
      ownerId: document.ownerId,
      organizationId: document.organizationId,
      signedPdf: document.signedPdf,
      signedPdfKey: document.signedPdfKey,
    })
    .from(document)
    .where(eq(document.id, documentId));
  if (
    !doc ||
    !isAuthorized(doc, viewer) ||
    (!doc.signedPdf && !doc.signedPdfKey)
  )
    return { ok: false, error: "not_found" };
  if (!viewer.interactive)
    return { ok: false, error: "interactive_session_required" };

  const bytes = await loadPdf(doc.signedPdf ?? "", doc.signedPdfKey);
  await appendProvenance(db, documentId, {
    type: "document.downloaded",
    data: { by: viewer.email || viewer.sub, via: "account" },
  });
  return { ok: true, bytes };
};

/** A signer's completed document, when it holds a sensitive field */
const sensitiveSignerDocument = async (db: Db, signToken: string) => {
  const [row] = await db
    .select({
      signerId: signer.id,
      signerName: signer.name,
      email: signer.email,
      otpCodeHash: signer.otpCodeHash,
      otpExpiresAt: signer.otpExpiresAt,
      otpAttempts: signer.otpAttempts,
      documentId: document.id,
      documentName: document.name,
      status: document.status,
      signedPdf: document.signedPdf,
      signedPdfKey: document.signedPdfKey,
    })
    .from(signer)
    .innerJoin(document, eq(signer.documentId, document.id))
    .where(eq(signer.signToken, signToken));
  if (!row) return { found: false as const };
  const sealed =
    row.status === "completed" &&
    (row.signedPdf !== null || row.signedPdfKey !== null);
  const available =
    sealed &&
    row.email !== null &&
    (await hasSensitiveFields(db, row.documentId));
  return { found: true as const, available, row };
};

/** Whether a sign token's signed copy may only be downloaded with a code */
export const signerDownloadNeedsCode = async (
  db: Db,
  signToken: string,
): Promise<boolean> => {
  const [row] = await db
    .select({ documentId: signer.documentId })
    .from(signer)
    .where(eq(signer.signToken, signToken));
  return row ? hasSensitiveFields(db, row.documentId) : false;
};

export type DownloadCodeIssue =
  | { ok: true; maskedEmail: string }
  | { ok: false; error: "not_found" | "not_available" };

/**
 * Email a signer a fresh one-time code that unlocks one download of their
 * signed copy. The code is stored only as a hash and never returned
 */
export const issueDownloadCode = async (
  db: Db,
  signToken: string,
): Promise<DownloadCodeIssue> => {
  const found = await sensitiveSignerDocument(db, signToken);
  if (!found.found) return { ok: false, error: "not_found" };
  if (!found.available || !found.row.email)
    return { ok: false, error: "not_available" };
  const code = generateOtpCode();
  await db
    .update(signer)
    .set({
      otpCodeHash: await hashOtpCode(code),
      otpExpiresAt: new Date(Date.now() + OTP_TTL_MS),
      otpAttempts: 0,
    })
    .where(eq(signer.id, found.row.signerId));
  await sendOtpEmail({
    to: found.row.email,
    signerName: found.row.signerName,
    documentName: found.row.documentName,
    code,
    purpose: "download",
  });
  return { ok: true, maskedEmail: maskEmail(found.row.email) };
};

export type CodeDownload =
  | { ok: true; bytes: Uint8Array; documentName: string }
  | {
      ok: false;
      error:
        | "not_found"
        | "not_available"
        | "no_code"
        | "expired"
        | "too_many_attempts"
        | "invalid_code";
    };

/**
 * Exchange a download code for the signed copy. A code works once: it is
 * burned on success, and after too many wrong tries. Each download is
 * recorded in the ledger
 */
export const downloadWithCode = async (
  db: Db,
  signToken: string,
  code: string,
): Promise<CodeDownload> => {
  const found = await sensitiveSignerDocument(db, signToken);
  if (!found.found) return { ok: false, error: "not_found" };
  if (!found.available) return { ok: false, error: "not_available" };
  const { row } = found;
  if (!row.otpCodeHash || !row.otpExpiresAt)
    return { ok: false, error: "no_code" };
  if (row.otpExpiresAt.getTime() <= Date.now())
    return { ok: false, error: "expired" };
  if (row.otpAttempts >= OTP_MAX_ATTEMPTS)
    return { ok: false, error: "too_many_attempts" };

  if (!(await verifyOtpCode((code ?? "").trim(), row.otpCodeHash))) {
    await db
      .update(signer)
      .set({ otpAttempts: row.otpAttempts + 1 })
      .where(eq(signer.id, row.signerId));
    return { ok: false, error: "invalid_code" };
  }

  await db
    .update(signer)
    .set({ otpCodeHash: null, otpExpiresAt: null, otpAttempts: 0 })
    .where(eq(signer.id, row.signerId));
  const bytes = await loadPdf(row.signedPdf ?? "", row.signedPdfKey);
  await appendProvenance(db, row.documentId, {
    type: "document.downloaded",
    data: { signer: row.signerName, via: "email_otp" },
  });
  return { ok: true, bytes, documentName: row.documentName };
};

/**
 * Templates: a reusable document plus its field layout that an owner can start
 * new signing requests from. Saved templates are account-scoped (owner only);
 * built-in templates (see builtinTemplates) are offered to every account.
 */

import { and, asc, desc, eq, inArray, or } from "drizzle-orm";
import type { Db } from "../db/client.ts";
import type { Document, Template, TemplateField } from "../db/schema.ts";
import { document, field, signer, template } from "../db/schema.ts";
import describeError from "../logging/describeError.ts";
import namedError from "../logging/namedError.ts";
import { loadPdf } from "../storage/pdfStore.ts";
import { BUILTIN_TEMPLATES, builtinTemplate } from "./builtinTemplates.ts";
import type { CoverPages, SignatureBlock } from "./coverPages.ts";
import {
  COVER_TEXT_MAX,
  COVER_TITLE_MAX,
  prependCover,
  renderCoverPages,
  SIGNATURE_LABEL_MAX,
} from "./coverPages.ts";
import type {
  DraftRequest,
  DraftSignerInput,
  SendResult,
} from "./documentService.ts";
import {
  createDraft,
  parseFieldOptions,
  sendOwnedDraft,
} from "./documentService.ts";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** A template saved before roles existed has a single signer role */
const LEGACY_ROLES = ["Signer 1"];

/**
 * Store a document's PDF and field layout as a template owned by its owner.
 * Each signer becomes a role in signing order ("Signer 1", "Signer 2", ...) and
 * every field records the role of the signer it was assigned to, along with its
 * options, requirement and styling, so a template reproduces the whole layout.
 * Unassigned fields go to the first role.
 */
const storeTemplate = async (
  db: Db,
  doc: Document,
  ownerId: string,
): Promise<{ id: string }> => {
  const signers = await db
    .select({ id: signer.id })
    .from(signer)
    .where(eq(signer.documentId, doc.id))
    .orderBy(asc(signer.orderIndex));
  const roleOf = new Map(signers.map((s, i) => [s.id, i]));
  const fields = await db
    .select()
    .from(field)
    .where(eq(field.documentId, doc.id));
  const layout: TemplateField[] = fields.map((f) => ({
    type: f.type,
    page: f.page,
    x: f.x,
    y: f.y,
    width: f.width,
    height: f.height,
    role: f.signerId ? (roleOf.get(f.signerId) ?? 0) : 0,
    options: parseFieldOptions(f.options),
    required: f.required,
    groupId: f.groupId,
    dateFormat: f.dateFormat,
    color: f.color,
    sensitive: f.sensitive,
    format: f.format,
  }));
  const roles =
    signers.length > 0
      ? signers.map((_, i) => `Signer ${i + 1}`)
      : LEGACY_ROLES;

  // the template keeps the PDF inline (base64); load it from object storage
  // first when the source document's bytes were externalized
  const pdfBytes = await loadPdf(doc.originalPdf, doc.originalPdfKey);
  const [row] = await db
    .insert(template)
    .values({
      name: doc.name,
      ownerId,
      pdfBase64: Buffer.from(pdfBytes).toString("base64"),
      fields: layout,
      roles,
    })
    .returning({ id: template.id });
  if (!row) throw new Error("failed to create template");
  return { id: row.id };
};

/**
 * Save a draft's document and field layout as a template. The draft must have
 * an owner (the sender was signed in); returns null otherwise.
 */
export const saveTemplateFromDraft = async (
  db: Db,
  docId: string,
  manageToken: string,
): Promise<{ id: string } | null> => {
  const [doc] = await db
    .select()
    .from(document)
    .where(and(eq(document.id, docId), eq(document.manageToken, manageToken)));
  if (!doc?.ownerId) return null;
  return storeTemplate(db, doc, doc.ownerId);
};

/**
 * Save a template from a draft the signed-in owner owns (by owner id, or a
 * shared workspace), for the app's owner-scoped flow. Returns null when the
 * caller may not access the document.
 */
export const saveTemplateFromOwnedDraft = async (
  db: Db,
  docId: string,
  ownerId: string,
  workspaceIds: string[],
): Promise<{ id: string } | null> => {
  const access =
    workspaceIds.length > 0
      ? or(
          eq(document.ownerId, ownerId),
          inArray(document.organizationId, workspaceIds),
        )
      : eq(document.ownerId, ownerId);
  const [doc] = await db
    .select()
    .from(document)
    .where(and(eq(document.id, docId), access));
  if (!doc?.ownerId) return null;
  return storeTemplate(db, doc, doc.ownerId);
};

export interface TemplateSummary {
  id: string;
  name: string;
  createdAt: string;
  fieldCount: number;
  /** signer role labels in signing order; one signer is needed per role */
  roles: string[];
  /** a template shipped with Signet, offered to every account */
  builtIn: boolean;
}

/** When the built-in templates were last revised, shown as their date */
const BUILTIN_CREATED_AT = "2024-03-01T00:00:00.000Z";

/** List the built-in templates, then an owner's own templates, newest first */
export const listTemplates = async (
  db: Db,
  ownerId: string,
): Promise<TemplateSummary[]> => {
  const rows = await db
    .select()
    .from(template)
    .where(eq(template.ownerId, ownerId))
    .orderBy(desc(template.createdAt));
  return [
    ...BUILTIN_TEMPLATES.map((t) => ({
      id: t.id,
      name: t.name,
      createdAt: BUILTIN_CREATED_AT,
      fieldCount: t.fields.length,
      roles: t.roles,
      builtIn: true,
    })),
    ...rows.map((t) => ({
      id: t.id,
      name: t.name,
      createdAt: t.createdAt.toISOString(),
      fieldCount: (t.fields ?? []).length,
      roles: t.roles ?? LEGACY_ROLES,
      builtIn: false,
    })),
  ];
};

/** A template to start a document from: a built-in one or one the owner saved */
interface TemplateSource {
  name: string;
  roles: string[];
  fields: TemplateField[];
  pdf: () => Promise<Uint8Array>;
}

/** Resolve a built-in id or one of the owner's own templates, else null */
const resolveTemplate = async (
  db: Db,
  templateId: string,
  ownerId: string,
): Promise<TemplateSource | null> => {
  const builtin = builtinTemplate(templateId);
  if (builtin) return builtin;
  const tpl = await ownedTemplate(db, templateId, ownerId);
  if (!tpl) return null;
  return {
    name: tpl.name,
    roles: tpl.roles ?? LEGACY_ROLES,
    fields: tpl.fields ?? [],
    pdf: async () => Uint8Array.from(Buffer.from(tpl.pdfBase64, "base64")),
  };
};

export type FromTemplateResult =
  | { ok: true; draft: DraftRequest }
  | { ok: false; error: "not_found" | "signers_for_each_role" };

/** The template an owner owns, or null */
const ownedTemplate = async (
  db: Db,
  templateId: string,
  ownerId: string,
): Promise<Template | null> => {
  // a malformed id can match nothing; answer not-found instead of letting the
  // database reject the uuid cast
  if (!UUID.test(templateId)) return null;
  const [tpl] = await db
    .select()
    .from(template)
    .where(and(eq(template.id, templateId), eq(template.ownerId, ownerId)));
  return tpl ?? null;
};

/** A draft of the template's PDF and layout, with signers filling its roles */
const draftFromTemplate = async (
  db: Db,
  tpl: TemplateSource,
  ownerId: string,
  signers: DraftSignerInput[],
  ownerEmail?: string,
  organizationId?: string,
): Promise<DraftRequest> =>
  createDraft(db, {
    name: tpl.name,
    pdf: await tpl.pdf(),
    signers,
    ownerId,
    ownerEmail,
    organizationId,
    fields: tpl.fields,
  });

/**
 * Start a new draft from a template the owner owns. Signers fill the template's
 * roles in order, so each field lands with the signer of its role; there must
 * be at least one signer per role (extra signers are added with no fields)
 */
export const createDraftFromTemplate = async (
  db: Db,
  templateId: string,
  ownerId: string,
  signers: DraftSignerInput[],
  ownerEmail?: string,
  organizationId?: string,
): Promise<FromTemplateResult> => {
  const tpl = await resolveTemplate(db, templateId, ownerId);
  if (!tpl) return { ok: false, error: "not_found" };
  if (signers.length < tpl.roles.length)
    return { ok: false, error: "signers_for_each_role" };
  const draft = await draftFromTemplate(
    db,
    tpl,
    ownerId,
    signers,
    ownerEmail,
    organizationId,
  );
  return { ok: true, draft };
};

/** The most documents one bulk send may create, to bound a single request */
export const BULK_SEND_MAX = 100;

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export interface BulkSendInput {
  /** the sender's display name, for signing emails */
  senderName?: string;
  /** an optional note to every signer */
  message?: string;
  templateId: string;
  ownerId: string;
  ownerEmail?: string;
  organizationId?: string;
  workspaceIds: string[];
  /** one row per document: a signer (name and email) for each template role */
  rows: DraftSignerInput[][];
}

export type BulkSendResult =
  | {
      ok: true;
      /** each row that became a sent document, with its signers' links */
      sent: ({ index: number; documentId: string } & SendResult)[];
      /** rows that failed after validation (the others were still sent) */
      failed: number[];
    }
  | { ok: false; error: "no_rows" | "too_many_rows" | "not_found" }
  | { ok: false; error: "invalid_rows"; rows: number[] };

/**
 * Send the same template to many recipients: each row becomes its own document
 * from the template, with that row's signers filling the roles, and is sent
 * immediately. Every row is validated before anything is created (a signer for
 * each role, each with a name and a deliverable email), so a bad batch never
 * half-sends. Rows run one at a time; a row that fails after validation is
 * reported and does not stop the rest.
 */
export const bulkSendFromTemplate = async (
  db: Db,
  input: BulkSendInput,
): Promise<BulkSendResult> => {
  if (input.rows.length === 0) return { ok: false, error: "no_rows" };
  if (input.rows.length > BULK_SEND_MAX)
    return { ok: false, error: "too_many_rows" };
  const tpl = await resolveTemplate(db, input.templateId, input.ownerId);
  if (!tpl) return { ok: false, error: "not_found" };

  const roleCount = tpl.roles.length;
  const invalid = input.rows.flatMap((row, i) =>
    row.length < roleCount ||
    row.some((s) => !s.name?.trim() || !EMAIL.test(s.email?.trim() ?? ""))
      ? [i]
      : [],
  );
  if (invalid.length > 0)
    return { ok: false, error: "invalid_rows", rows: invalid };

  const sent: ({ index: number; documentId: string } & SendResult)[] = [];
  const failed: number[] = [];
  for (const [index, row] of input.rows.entries()) {
    try {
      const draft = await draftFromTemplate(
        db,
        tpl,
        input.ownerId,
        row.map((s) => ({ name: s.name.trim(), email: s.email?.trim() })),
        input.ownerEmail,
        input.organizationId,
      );
      const result = await sendOwnedDraft(
        db,
        draft.id,
        input.ownerId,
        input.workspaceIds,
        { senderName: input.senderName, message: input.message },
      );
      if (!result) throw namedError("DraftNotSent", "send failed");
      sent.push({ index, documentId: draft.id, ...result });
    } catch (err) {
      console.error("[signet] bulk send row failed", index, describeError(err));
      failed.push(index);
    }
  }
  return { ok: true, sent, failed };
};

export interface SendTemplateInput {
  templateId: string;
  ownerId: string;
  ownerEmail?: string;
  /** the sender's display name, for signing emails */
  ownerName?: string;
  organizationId?: string;
  workspaceIds: string[];
  /** a signer (name and email) for each template role, in role order */
  signers: DraftSignerInput[];
  /** the document's name; the template's name when omitted */
  name?: string;
  message?: string;
  /** "email_otp" to have each signer confirm a one-time code first */
  verification?: "none" | "email_otp";
  /** a text document placed before the template, signed by the first signer */
  cover?: { title: string; text: string };
  /**
   * The sender countersigns the cover after every other signer has signed:
   * they are added as the last signer, with their own signature and date line
   * on the cover under `label`, one line per line (e.g. "Bea Owner\nOwner\nAcme LLC") and no field on
   * the template, and the document is signed in order. Needs a cover and the
   * sender's email
   */
  countersign?: { label: string };
  /** create the document without sending it (nothing is emailed) */
  draft?: boolean;
}

export type SendTemplateResult =
  | {
      ok: true;
      documentId: string;
      status: "sent" | "draft";
      /** who to email now, when sent */
      sent: SendResult | null;
    }
  | {
      ok: false;
      error:
        | "not_found"
        | "signers_for_each_role"
        | "invalid_signers"
        | "invalid_cover"
        | "invalid_countersign";
    };

/**
 * Create one document from a template (built-in or the owner's own), with an
 * optional cover document placed before it, addressed to a signer per role,
 * and send it unless asked for a draft. With a countersign, the sender signs
 * the cover last, in order, so they are emailed their link only once the
 * others have signed. The caller emails the signers who are active now
 */
export const sendTemplate = async (
  db: Db,
  input: SendTemplateInput,
): Promise<SendTemplateResult> => {
  const tpl = await resolveTemplate(db, input.templateId, input.ownerId);
  if (!tpl) return { ok: false, error: "not_found" };
  if (input.signers.length < tpl.roles.length)
    return { ok: false, error: "signers_for_each_role" };
  if (
    input.signers.some(
      (s) => !s.name?.trim() || !EMAIL.test(s.email?.trim() ?? ""),
    )
  )
    return { ok: false, error: "invalid_signers" };

  const signers = input.signers.map((s) => ({
    name: s.name.trim(),
    email: s.email?.trim(),
  }));

  // the sender countersigns as the last signer, on the cover only
  const countersignLabel = input.countersign?.label?.trim() ?? "";
  const countersignerEmail = input.ownerEmail?.trim() ?? "";
  if (
    input.countersign &&
    (!input.cover ||
      !countersignLabel ||
      countersignLabel.length > SIGNATURE_LABEL_MAX ||
      !EMAIL.test(countersignerEmail))
  )
    return { ok: false, error: "invalid_countersign" };
  const blocks: SignatureBlock[] | undefined = input.countersign
    ? [
        { label: signers[0]?.name ?? "Signature", role: 0 },
        { label: countersignLabel, role: signers.length },
      ]
    : undefined;
  if (input.countersign)
    signers.push({
      name: input.ownerName?.trim() || countersignerEmail,
      email: countersignerEmail,
    });

  let pdf = await tpl.pdf();
  let fields = tpl.fields;
  if (input.cover) {
    const title = input.cover.title?.trim() ?? "";
    const text = input.cover.text?.trim() ?? "";
    if (
      !title ||
      !text ||
      title.length > COVER_TITLE_MAX ||
      text.length > COVER_TEXT_MAX
    )
      return { ok: false, error: "invalid_cover" };
    const cover: CoverPages = await renderCoverPages(title, text, blocks);
    ({ pdf, fields } = await prependCover(cover, pdf, fields));
  }

  const draft = await createDraft(db, {
    name: input.name?.trim().slice(0, 200) || tpl.name,
    pdf,
    signers,
    ownerId: input.ownerId,
    ownerEmail: input.ownerEmail,
    ownerName: input.ownerName,
    organizationId: input.organizationId,
    signingMode: input.countersign ? "sequential" : "parallel",
    verificationLevel:
      input.verification === "email_otp" ? "email_otp" : "none",
    fields,
  });
  if (input.draft)
    return { ok: true, documentId: draft.id, status: "draft", sent: null };

  const sent = await sendOwnedDraft(
    db,
    draft.id,
    input.ownerId,
    input.workspaceIds,
    { senderName: input.ownerName, message: input.message },
  );
  if (!sent) throw new Error("template send failed");
  return { ok: true, documentId: draft.id, status: "sent", sent };
};

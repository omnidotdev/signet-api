/**
 * Signet's part of a person's "Download your data" archive, which Gatekeeper
 * assembles in the background and fetches from `GET /account-export/:userId`
 * (see `routes.ts`).
 *
 * Every row is mapped onto an explicit whitelist of fields; nothing is spread
 * through, so a column added later never reaches an archive unless it is named
 * here. That is what keeps out each signer's link token and access code, the
 * sender's manage token, one-time code hashes, API key hashes, and the stored
 * PDF and signature image bytes. Rows are read a page at a time and written as
 * they are read
 */

import type { SQL } from "drizzle-orm";
import { and, asc, eq, inArray, isNotNull, isNull, sql } from "drizzle-orm";
import type { AnyPgColumn } from "drizzle-orm/pg-core";
import type { Db } from "../db/client.ts";
import {
  apiKey,
  document,
  field,
  signatureEvent,
  signer,
  template,
  userSignature,
} from "../db/schema.ts";
import type { JsonPart } from "./jsonStream.ts";
import { isoTimestamp, pagedRows } from "./jsonStream.ts";

/** Documents read per page; each page then reads its signers, fields, events */
const DOCUMENT_PAGE_SIZE = 100;

/** Rows read per page for small rows */
const PAGE_SIZE = 1000;

/**
 * Templates read per page. Only their field layouts are read (never the PDF),
 * but a layout can hold many fields
 */
const TEMPLATE_PAGE_SIZE = 200;

/** What Signet keeps that the archive leaves out, and how to get it */
const SIGNET_NOT_INCLUDED = [
  {
    what: "The original and signed PDF files of your documents, and their signing certificates",
    how: "Download them from each document in Signet: the signed PDF and its certificate once everyone has signed, the original before then. Each document here lists whether a signed PDF exists.",
  },
  {
    what: "The PDF behind each of your templates",
    how: "Start a document from the template in Signet and download it.",
  },
  {
    what: "Signature images (your saved signature, and those drawn by signers)",
    how: "Your saved signature is shown in Signet's signature settings; signers' drawn signatures are stamped into each signed PDF.",
  },
  {
    what: "Signing links, access codes, and one-time verification codes",
    how: "They are credentials and are never exported. Signers use the link in their signing email.",
  },
  {
    what: "API key secrets",
    how: "Only a fingerprint of each key is kept and the secret is shown once when the key is made. Make a new key in Signet if you need one.",
  },
  {
    what: "The files, other signers, and full history of documents other people sent you to sign",
    how: "Each one is listed under documentsSentToYou with your own part in it. The document belongs to its sender: your signing email links to it, and the signed copy is emailed to every signer when everyone has signed.",
  },
  {
    what: "Documents in team workspaces",
    how: "They belong to the team workspace. Download them from Signet with that workspace selected.",
  },
] as const satisfies ReadonlyArray<{ what: string; how: string }>;

/* -------------------------------------------------------------------------- */
/* Paging                                                                     */
/* -------------------------------------------------------------------------- */

/**
 * Where a page ends: the last row's id and its creation time as Postgres
 * writes it. Read as text, not a Date, so the microseconds Postgres keeps
 * survive (a millisecond Date would repeat or skip rows made in the same
 * millisecond)
 */
interface Cursor {
  id: string;
  cursor: string;
}

/** The creation time column as a cursor value */
const cursorOf = (createdAt: AnyPgColumn) =>
  sql<string>`${createdAt}::text`.mapWith(String);

/** Rows after `after` in (createdAt, id) order, every row when undefined */
const afterRow = (
  createdAt: AnyPgColumn,
  id: AnyPgColumn,
  after: Cursor | undefined,
): SQL | undefined =>
  after
    ? sql`(${createdAt}, ${id}) > (${after.cursor}::timestamptz, ${after.id}::uuid)`
    : undefined;

/** Every row a keyset query reads, a page at a time */
const keysetRows = <Row extends Cursor>(
  readPage: (after: Cursor | undefined, limit: number) => PromiseLike<Row[]>,
  pageSize: number,
) => pagedRows<Row>((after) => readPage(after, pageSize), pageSize);

/* -------------------------------------------------------------------------- */
/* Documents                                                                  */
/* -------------------------------------------------------------------------- */

/** The document columns the export reads: never a PDF, key, or token */
const documentColumns = {
  id: document.id,
  name: document.name,
  status: document.status,
  workspaceId: document.organizationId,
  ownerId: document.ownerId,
  ownerEmail: document.ownerEmail,
  ownerName: document.ownerName,
  message: document.message,
  signingMode: document.signingMode,
  verificationLevel: document.verificationLevel,
  version: document.version,
  previousVersionId: document.previousVersionId,
  contentHash: document.contentHash,
  // Whether a sealed PDF exists, without reading it
  hasSignedPdf: sql<boolean>`(${document.signedPdfKey} is not null or coalesce(${document.signedPdf}, '') <> '')`,
  sentAt: document.sentAt,
  expiresAt: document.expiresAt,
  expiryWarnedAt: document.expiryWarnedAt,
  createdAt: document.createdAt,
  updatedAt: document.updatedAt,
  cursor: cursorOf(document.createdAt),
};

/** A page of documents matching `where` */
const readDocumentPage = (
  db: Db,
  where: SQL | undefined,
  after: Cursor | undefined,
  limit: number,
) =>
  db
    .select(documentColumns)
    .from(document)
    .where(and(where, afterRow(document.createdAt, document.id, after)))
    .orderBy(asc(document.createdAt), asc(document.id))
    .limit(limit);

type DocumentRow = Awaited<ReturnType<typeof readDocumentPage>>[number];

/** Dropdown and radio choices, stored as a JSON array */
const parseOptions = (options: string | null): string[] | null => {
  if (!options) return null;

  try {
    const parsed: unknown = JSON.parse(options);

    return Array.isArray(parsed)
      ? parsed.filter((option) => typeof option === "string")
      : null;
  } catch {
    return null;
  }
};

/** Group rows by their document id */
const byDocument = <Row extends { documentId: string }>(rows: Row[]) => {
  const groups = new Map<string, Row[]>();

  for (const row of rows) {
    const group = groups.get(row.documentId) ?? [];

    group.push(row);
    groups.set(row.documentId, group);
  }

  return groups;
};

/**
 * One page of documents with each one's signers, fields, and audit trail,
 * read for the whole page at once
 */
const withChildren = async (db: Db, docs: DocumentRow[]) => {
  const ids = docs.map((doc) => doc.id);

  if (ids.length === 0) return [];

  const [signers, fields, events] = await Promise.all([
    db
      .select({
        id: signer.id,
        documentId: signer.documentId,
        name: signer.name,
        email: signer.email,
        status: signer.status,
        orderIndex: signer.orderIndex,
        color: signer.color,
        signatureFont: signer.signatureFont,
        hasSignatureImage: sql<boolean>`(${signer.signatureImage} is not null)`,
        accessCodeRequired: sql<boolean>`(${signer.accessCode} is not null)`,
        lastReminderAt: signer.lastReminderAt,
        signedAt: signer.signedAt,
        identityVerifiedAt: signer.otpVerifiedAt,
      })
      .from(signer)
      .where(inArray(signer.documentId, ids))
      .orderBy(asc(signer.documentId), asc(signer.orderIndex), asc(signer.id)),
    db
      .select({
        id: field.id,
        documentId: field.documentId,
        signerId: field.signerId,
        type: field.type,
        options: field.options,
        groupId: field.groupId,
        page: field.page,
        x: field.x,
        y: field.y,
        width: field.width,
        height: field.height,
        required: field.required,
        source: field.source,
        value: field.value,
        dateFormat: field.dateFormat,
        color: field.color,
      })
      .from(field)
      .where(inArray(field.documentId, ids))
      .orderBy(asc(field.documentId), asc(field.page), asc(field.id)),
    db
      .select({
        documentId: signatureEvent.documentId,
        index: signatureEvent.index,
        type: signatureEvent.type,
        data: signatureEvent.data,
        prevHash: signatureEvent.prevHash,
        hash: signatureEvent.hash,
        createdAt: signatureEvent.createdAt,
      })
      .from(signatureEvent)
      .where(inArray(signatureEvent.documentId, ids))
      .orderBy(asc(signatureEvent.documentId), asc(signatureEvent.index)),
  ]);

  const signersOf = byDocument(signers);
  const fieldsOf = byDocument(fields);
  const eventsOf = byDocument(events);

  return docs.map((doc) => ({
    id: doc.id,
    name: doc.name,
    status: doc.status,
    workspaceId: doc.workspaceId,
    sender: {
      id: doc.ownerId,
      email: doc.ownerEmail,
      name: doc.ownerName,
    },
    message: doc.message,
    signingMode: doc.signingMode,
    verificationLevel: doc.verificationLevel,
    version: doc.version,
    previousVersionId: doc.previousVersionId,
    contentHash: doc.contentHash,
    hasSignedPdf: Boolean(doc.hasSignedPdf),
    sentAt: isoTimestamp(doc.sentAt),
    expiresAt: isoTimestamp(doc.expiresAt),
    expiryWarnedAt: isoTimestamp(doc.expiryWarnedAt),
    createdAt: isoTimestamp(doc.createdAt),
    updatedAt: isoTimestamp(doc.updatedAt),
    signers: (signersOf.get(doc.id) ?? []).map((row) => ({
      id: row.id,
      name: row.name,
      email: row.email,
      status: row.status,
      order: row.orderIndex,
      color: row.color,
      signatureFont: row.signatureFont,
      hasSignatureImage: Boolean(row.hasSignatureImage),
      accessCodeRequired: Boolean(row.accessCodeRequired),
      lastRemindedAt: isoTimestamp(row.lastReminderAt),
      signedAt: isoTimestamp(row.signedAt),
      identityVerifiedAt: isoTimestamp(row.identityVerifiedAt),
    })),
    fields: (fieldsOf.get(doc.id) ?? []).map((row) => ({
      id: row.id,
      signerId: row.signerId,
      type: row.type,
      options: parseOptions(row.options),
      groupId: row.groupId,
      page: row.page,
      x: row.x,
      y: row.y,
      width: row.width,
      height: row.height,
      required: row.required,
      source: row.source,
      value: row.value,
      dateFormat: row.dateFormat,
      color: row.color,
    })),
    // The tamper-evident audit trail, each event exactly as it was hashed so
    // the chain can still be checked. Events never record a link token,
    // access code, or one-time code
    auditTrail: (eventsOf.get(doc.id) ?? []).map((row) => ({
      index: row.index,
      type: row.type,
      data: row.data,
      prevHash: row.prevHash,
      hash: row.hash,
      createdAt: isoTimestamp(row.createdAt),
    })),
  }));
};

/** Every document matching `where`, each with its signers, fields, trail */
async function* documents(db: Db, where: SQL | undefined) {
  let after: Cursor | undefined;

  for (;;) {
    const page = await readDocumentPage(db, where, after, DOCUMENT_PAGE_SIZE);

    yield* await withChildren(db, page);

    const last = page.at(-1);

    if (page.length < DOCUMENT_PAGE_SIZE || !last) return;

    after = last;
  }
}

/* -------------------------------------------------------------------------- */
/* Sections                                                                   */
/* -------------------------------------------------------------------------- */

/** The person's saved signature (never the image itself), null without one */
const readSavedSignature = async (db: Db, userId: string) => {
  const [row] = await db
    .select({
      typedName: userSignature.typedName,
      mode: userSignature.mode,
      font: userSignature.font,
      hasImage: sql<boolean>`(${userSignature.image} is not null)`,
      updatedAt: userSignature.updatedAt,
    })
    .from(userSignature)
    .where(eq(userSignature.ownerId, userId));

  return row
    ? {
        typedName: row.typedName,
        mode: row.mode,
        font: row.font,
        hasImage: Boolean(row.hasImage),
        updatedAt: isoTimestamp(row.updatedAt),
      }
    : null;
};

/**
 * Records tied to the person themself: their saved signature, templates (a
 * person's, not a workspace's), API keys (never the secret or its hash), and
 * documents they sent outside any workspace
 */
const userSection = (
  db: Db,
  userId: string,
  savedSignature: Awaited<ReturnType<typeof readSavedSignature>>,
): JsonPart => ({
  id: userId,
  savedSignature,
  templates: (async function* () {
    for await (const row of keysetRows(
      (after, limit) =>
        db
          .select({
            id: template.id,
            name: template.name,
            fields: template.fields,
            roles: template.roles,
            createdAt: template.createdAt,
            cursor: cursorOf(template.createdAt),
          })
          .from(template)
          .where(
            and(
              eq(template.ownerId, userId),
              afterRow(template.createdAt, template.id, after),
            ),
          )
          .orderBy(asc(template.createdAt), asc(template.id))
          .limit(limit),
      TEMPLATE_PAGE_SIZE,
    )) {
      yield {
        id: row.id,
        name: row.name,
        signerRoles: row.roles ?? ["Signer 1"],
        fields: (Array.isArray(row.fields) ? row.fields : []).map((f) => ({
          type: f.type,
          page: f.page,
          x: f.x,
          y: f.y,
          width: f.width,
          height: f.height,
          role: f.role ?? 0,
          options: f.options ?? null,
          required: f.required ?? true,
          groupId: f.groupId ?? null,
          dateFormat: f.dateFormat ?? null,
          color: f.color ?? null,
        })),
        createdAt: isoTimestamp(row.createdAt),
      };
    }
  })(),
  apiKeys: (async function* () {
    for await (const row of keysetRows(
      (after, limit) =>
        db
          .select({
            id: apiKey.id,
            name: apiKey.name,
            workspaceId: apiKey.organizationId,
            createdAt: apiKey.createdAt,
            lastUsedAt: apiKey.lastUsedAt,
            revokedAt: apiKey.revokedAt,
            cursor: cursorOf(apiKey.createdAt),
          })
          .from(apiKey)
          .where(
            and(
              eq(apiKey.ownerId, userId),
              afterRow(apiKey.createdAt, apiKey.id, after),
            ),
          )
          .orderBy(asc(apiKey.createdAt), asc(apiKey.id))
          .limit(limit),
      PAGE_SIZE,
    )) {
      yield {
        id: row.id,
        name: row.name,
        workspaceId: row.workspaceId,
        createdAt: isoTimestamp(row.createdAt),
        lastUsedAt: isoTimestamp(row.lastUsedAt),
        revokedAt: isoTimestamp(row.revokedAt),
      };
    }
  })(),
  // Sent while signed in but with no workspace: only the sender can open them
  documents: documents(
    db,
    and(eq(document.ownerId, userId), isNull(document.organizationId)),
  ),
});

/** The signer columns the export reads for a document sent to the person */
const sentToYouColumns = {
  id: signer.id,
  documentId: document.id,
  documentName: document.name,
  documentStatus: document.status,
  senderName: document.ownerName,
  senderEmail: document.ownerEmail,
  message: document.message,
  hasSignedPdf: documentColumns.hasSignedPdf,
  sentAt: document.sentAt,
  expiresAt: document.expiresAt,
  name: signer.name,
  email: signer.email,
  status: signer.status,
  orderIndex: signer.orderIndex,
  signatureFont: signer.signatureFont,
  hasSignatureImage: sql<boolean>`(${signer.signatureImage} is not null)`,
  signedAt: signer.signedAt,
  identityVerifiedAt: signer.otpVerifiedAt,
  createdAt: document.createdAt,
  cursor: cursorOf(document.createdAt),
};

type SentToYouRow = Awaited<ReturnType<typeof readSentToYouPage>>[number];

/**
 * A page of the signer places held by `address` on documents someone else
 * sent. Matched case-insensitively, as mail is delivered; drafts were never
 * sent to anyone, and the person's own documents are exported in full already
 */
const readSentToYouPage = (
  db: Db,
  userId: string,
  address: string,
  after: Cursor | undefined,
  limit: number,
) =>
  db
    .select(sentToYouColumns)
    .from(signer)
    .innerJoin(document, eq(document.id, signer.documentId))
    .where(
      and(
        sql`lower(${signer.email}) = lower(${address})`,
        isNotNull(document.sentAt),
        sql`${document.ownerId} is distinct from ${userId}`,
        after
          ? sql`(${document.createdAt}, ${signer.id}) > (${after.cursor}::timestamptz, ${after.id}::uuid)`
          : undefined,
      ),
    )
    .orderBy(asc(document.createdAt), asc(signer.id))
    .limit(limit);

/**
 * The person's own part in one page of documents sent to them: the fields they
 * filled, and the audit events that name their address (viewing, identity
 * checks, signing). Other signers' details stay with the sender
 */
const sentToYouChildren = async (
  db: Db,
  address: string,
  rows: SentToYouRow[],
) => {
  if (rows.length === 0) return [];

  const [fields, events] = await Promise.all([
    db
      .select({
        signerId: field.signerId,
        type: field.type,
        page: field.page,
        value: field.value,
        required: field.required,
      })
      .from(field)
      .where(
        inArray(
          field.signerId,
          rows.map((row) => row.id),
        ),
      )
      .orderBy(asc(field.page), asc(field.id)),
    db
      .select({
        documentId: signatureEvent.documentId,
        type: signatureEvent.type,
        data: signatureEvent.data,
        createdAt: signatureEvent.createdAt,
      })
      .from(signatureEvent)
      .where(
        and(
          inArray(
            signatureEvent.documentId,
            rows.map((row) => row.documentId),
          ),
          sql`lower(${signatureEvent.data}->>'email') = lower(${address})`,
        ),
      )
      .orderBy(asc(signatureEvent.documentId), asc(signatureEvent.index)),
  ]);

  const eventsOf = byDocument(events);

  return rows.map((row) => ({
    document: {
      id: row.documentId,
      name: row.documentName,
      status: row.documentStatus,
      sender: { name: row.senderName, email: row.senderEmail },
      message: row.message,
      hasSignedPdf: Boolean(row.hasSignedPdf),
      sentAt: isoTimestamp(row.sentAt),
      expiresAt: isoTimestamp(row.expiresAt),
    },
    you: {
      name: row.name,
      email: row.email,
      status: row.status,
      order: row.orderIndex,
      signatureFont: row.signatureFont,
      hasSignatureImage: Boolean(row.hasSignatureImage),
      signedAt: isoTimestamp(row.signedAt),
      identityVerifiedAt: isoTimestamp(row.identityVerifiedAt),
    },
    yourFields: fields
      .filter((f) => f.signerId === row.id)
      .map((f) => ({
        type: f.type,
        page: f.page,
        required: f.required,
        value: f.value,
      })),
    yourActivity: (eventsOf.get(row.documentId) ?? []).map((event) => ({
      type: event.type,
      data: event.data,
      at: isoTimestamp(event.createdAt),
    })),
  }));
};

/** Every document sent to the person's address, with their part in each */
async function* documentsSentTo(db: Db, userId: string, address: string) {
  let after: Cursor | undefined;

  for (;;) {
    const page = await readSentToYouPage(
      db,
      userId,
      address,
      after,
      DOCUMENT_PAGE_SIZE,
    );

    yield* await sentToYouChildren(db, address, page);

    const last = page.at(-1);

    if (page.length < DOCUMENT_PAGE_SIZE || !last) return;

    after = last;
  }
}

export interface SignetExportArgs {
  db: Db;
  userId: string;
  personalWorkspaceId?: string;
  /** The person's verified email address, when Gatekeeper sent one */
  verifiedEmail?: string | null;
  now?: Date;
}

/**
 * Everything Signet holds for a person and their personal workspace (the
 * Gatekeeper organization documents are stamped with), as a document that
 * reads its rows only as it is written. The saved signature is read up front,
 * so an unreachable database fails before anything is sent
 * @throws When the database cannot be read
 */
export const buildSignetExport = async ({
  db,
  userId,
  personalWorkspaceId,
  verifiedEmail,
  now = new Date(),
}: SignetExportArgs): Promise<JsonPart> => {
  const savedSignature = await readSavedSignature(db, userId);

  return {
    product: "Signet",
    exportedAt: now.toISOString(),
    user: userSection(db, userId, savedSignature),
    // Only with a verified address: an unverified one could be someone else's
    documentsSentToYou: verifiedEmail
      ? documentsSentTo(db, userId, verifiedEmail)
      : null,
    workspace: personalWorkspaceId
      ? {
          id: personalWorkspaceId,
          documents: documents(
            db,
            eq(document.organizationId, personalWorkspaceId),
          ),
        }
      : null,
    notIncluded: SIGNET_NOT_INCLUDED.map((entry) => ({ ...entry })),
  };
};

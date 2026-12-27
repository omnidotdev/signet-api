import { sql } from "drizzle-orm";
import type { AnyPgColumn } from "drizzle-orm/pg-core";
import {
  boolean,
  doublePrecision,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";

/** A document uploaded for signature, with its original and signed bytes */
export const document = pgTable("document", {
  id: uuid("id").defaultRandom().primaryKey(),
  name: text("name").notNull(),
  /** draft | sent | completed | voided */
  status: text("status").notNull().default("draft"),
  contentHash: text("content_hash").notNull(),
  /** base64-encoded original PDF, empty when stored in object storage */
  originalPdf: text("original_pdf").notNull(),
  /** object-storage key for the original PDF, null when stored inline */
  originalPdfKey: text("original_pdf_key"),
  /** base64-encoded signed PDF, null until signed, empty when in object storage */
  signedPdf: text("signed_pdf"),
  /** object-storage key for the signed PDF, null when stored inline */
  signedPdfKey: text("signed_pdf_key"),
  /** capability token for the sender to track and manage the request */
  manageToken: text("manage_token").notNull(),
  /** parallel (any order) | sequential (one signer at a time by orderIndex) */
  signingMode: text("signing_mode").notNull().default("parallel"),
  /**
   * identity assurance required of each signer before they may sign:
   * none (possession of the link, plus any access code) | email_otp (a
   * one-time code emailed to the signer must be entered first)
   */
  verificationLevel: text("verification_level").notNull().default("none"),
  /** 1 for an original document; each revision is one higher */
  version: integer("version").notNull().default(1),
  /**
   * the version this document revises, when it is a new version of an earlier
   * document; the earlier one is kept untouched (voided first if it was still
   * out for signature)
   */
  previousVersionId: uuid("previous_version_id").references(
    (): AnyPgColumn => document.id,
    { onDelete: "set null" },
  ),
  /** when the draft was sent, the baseline for reminder timing */
  sentAt: timestamp("sent_at", { withTimezone: true }),
  /** Gatekeeper subject of the signed-in sender, null for anonymous sends */
  ownerId: text("owner_id"),
  /** workspace (Gatekeeper organization) the document belongs to, null if none */
  organizationId: text("organization_id"),
  /** denormalized sender email for dashboard display */
  ownerEmail: text("owner_email"),
  /** the sender's display name, so signing emails say who sent them */
  ownerName: text("owner_name"),
  /** an optional note from the sender, shown in each signing email */
  message: text("message"),
  /** when an unfinished request stops accepting signatures, null for never */
  expiresAt: timestamp("expires_at", { withTimezone: true }),
  /** when signers were warned the request is about to expire */
  expiryWarnedAt: timestamp("expiry_warned_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
});

/** A party asked to sign a document */
export const signer = pgTable(
  "signer",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    documentId: uuid("document_id")
      .notNull()
      .references(() => document.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    email: text("email"),
    /** capability token embedded in the signer's shareable link */
    signToken: text("sign_token").notNull(),
    /** optional access code the signer must enter to open the document */
    accessCode: text("access_code"),
    /** pending | viewed | signed | declined */
    status: text("status").notNull().default("pending"),
    orderIndex: integer("order_index").notNull().default(0),
    /** hex color used to tint this signer's fields in the editor */
    color: text("color"),
    /** base64 PNG of a drawn signature, stamped into this signer's fields */
    signatureImage: text("signature_image"),
    /** handwriting style of a typed signature (see signatureFonts), null = classic */
    signatureFont: text("signature_font"),
    /** when this signer was last reminded, to rate-limit reminder emails */
    lastReminderAt: timestamp("last_reminder_at", { withTimezone: true }),
    signedAt: timestamp("signed_at", { withTimezone: true }),
    /** bcrypt hash of the signer's current one-time verification code, if issued */
    otpCodeHash: text("otp_code_hash"),
    /** when the current one-time code expires; a code past this is never accepted */
    otpExpiresAt: timestamp("otp_expires_at", { withTimezone: true }),
    /** when this signer's identity was verified by one-time code; sticky once set */
    otpVerifiedAt: timestamp("otp_verified_at", { withTimezone: true }),
    /** failed attempts against the current code, to lock out brute force */
    otpAttempts: integer("otp_attempts").notNull().default(0),
  },
  (t) => [
    // A person's "Download your data" archive finds the documents sent to their
    // address; mail is delivered case-insensitively, so the lookup is too
    index("signer_lower_email_idx").on(sql`lower(${t.email})`),
  ],
);

/** One tamper-evident provenance event in a document's history */
export const signatureEvent = pgTable("signature_event", {
  id: uuid("id").defaultRandom().primaryKey(),
  documentId: uuid("document_id")
    .notNull()
    .references(() => document.id, { onDelete: "cascade" }),
  index: integer("index").notNull(),
  type: text("type").notNull(),
  data: jsonb("data").notNull(),
  prevHash: text("prev_hash").notNull(),
  hash: text("hash").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
});

/**
 * A fillable field placed on a document: a signature, date, initials, or text
 * box at a position on a page. Positions are PDF points with a bottom-left
 * origin (matching pdf-lib), so a detected position stamps where it was found.
 */
export const field = pgTable("field", {
  id: uuid("id").defaultRandom().primaryKey(),
  documentId: uuid("document_id")
    .notNull()
    .references(() => document.id, { onDelete: "cascade" }),
  /** the signer who fills this field, null until assigned */
  signerId: uuid("signer_id").references(() => signer.id, {
    onDelete: "set null",
  }),
  /** signature | date | initials | text | checkbox | dropdown | radio */
  type: text("type").notNull(),
  /** choices for a dropdown or radio field, as a JSON array of strings */
  options: text("options"),
  /** links the buttons of one radio group; they are mutually exclusive */
  groupId: text("group_id"),
  /** 1-based page number */
  page: integer("page").notNull(),
  x: doublePrecision("x").notNull(),
  y: doublePrecision("y").notNull(),
  width: doublePrecision("width").notNull(),
  height: doublePrecision("height").notNull(),
  required: boolean("required").notNull().default(true),
  /** how the field was placed: detected | manual */
  source: text("source").notNull().default("detected"),
  /** value stamped at sign time (typed signature, date string), null until then */
  value: text("value"),
  /** sender-chosen date style for a date field: iso | us | eu | long, null = iso */
  dateFormat: text("date_format"),
  /** sender-chosen ink for this field's mark, as #rrggbb; null uses the default */
  color: text("color"),
  /**
   * a text field holding a sensitive value (a tax ID): its value is sealed in
   * valueEncrypted and `value` only ever holds the mask (last 4 digits shown)
   */
  sensitive: boolean("sensitive").notNull().default(false),
  /** the format a sensitive value must match: ssn | ein, null for any text */
  format: text("format"),
  /** the sealed value of a sensitive field (see fieldCipher), null until signed */
  valueEncrypted: text("value_encrypted"),
  /** the field key version that sealed valueEncrypted, so keys can rotate */
  valueKeyVersion: integer("value_key_version"),
});

/** A field stored on a reusable template: its position plus how it behaves */
export interface TemplateField {
  type: string;
  page: number;
  x: number;
  y: number;
  width: number;
  height: number;
  /**
   * which signer role fills the field, as a 0-based index into the template's
   * roles; absent on templates saved before roles existed (role 0)
   */
  role?: number;
  /** choices for a dropdown or radio field */
  options?: string[] | null;
  required?: boolean;
  groupId?: string | null;
  dateFormat?: string | null;
  color?: string | null;
  /** a text field holding a sensitive value (see field.sensitive) */
  sensitive?: boolean;
  /** the format a sensitive value must match: ssn | ein */
  format?: string | null;
}

/** A reusable document + field layout an owner can start new documents from */
export const template = pgTable("template", {
  id: uuid("id").defaultRandom().primaryKey(),
  name: text("name").notNull(),
  /** Gatekeeper subject of the owner; templates are account-scoped */
  ownerId: text("owner_id").notNull(),
  /** base64-encoded PDF */
  pdfBase64: text("pdf_base64").notNull(),
  /** the field layout; each field names the signer role that fills it */
  fields: jsonb("fields").notNull().$type<TemplateField[]>(),
  /**
   * labels of the signer roles, in signing order ("Signer 1", ...); null on
   * templates saved before roles existed, which have a single role
   */
  roles: jsonb("roles").$type<string[]>(),
  createdAt: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
});

/** A signed-in user's adopted signature, reused across their documents and devices */
export const userSignature = pgTable("user_signature", {
  /** Gatekeeper subject of the user; one saved signature per account */
  ownerId: text("owner_id").primaryKey(),
  /** the typed full name, when the user adopted a typed signature */
  typedName: text("typed_name"),
  /** base64 PNG of a drawn or uploaded signature */
  image: text("image"),
  /** type | draw | upload: how the signature was adopted, to restore the editor */
  mode: text("mode").notNull().default("type"),
  /** handwriting style of the typed signature (see signatureFonts), null = classic */
  font: text("font"),
  updatedAt: timestamp("updated_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
});

/**
 * A managed API key an owner issues for programmatic access (server-to-server
 * sending). Only a SHA-256 hash of the secret is stored; the secret is shown
 * once at creation. A key acts as its owner, scoped to the workspace that was
 * active when it was issued, until it is revoked.
 */
export const apiKey = pgTable(
  "api_key",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    /** Gatekeeper subject of the owner the key acts as */
    ownerId: text("owner_id").notNull(),
    ownerEmail: text("owner_email"),
    /** workspace the key is scoped to, stamped on documents it creates */
    organizationId: text("organization_id"),
    name: text("name").notNull(),
    /** the first characters of the secret, shown so a key can be recognized */
    prefix: text("prefix").notNull(),
    /** hex SHA-256 of the full secret; lookups go through this */
    keyHash: text("key_hash").notNull().unique(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
    /** set when revoked; a revoked key never authenticates again */
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
  },
  (t) => [index("api_key_owner_idx").on(t.ownerId)],
);

/**
 * An idempotency key a product integration sent with a template send, so a
 * retried request (say, after a timeout) returns the document the first one
 * created instead of creating and emailing a second. Scoped to the
 * integration and workspace; a key without a document is a send still in
 * flight
 */
export const idempotencyKey = pgTable(
  "idempotency_key",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    /** the integration that sent it, as named in SIGNET_INTEGRATION_KEYS */
    integration: text("integration").notNull(),
    /** workspace (Gatekeeper organization) the send was for */
    organizationId: text("organization_id").notNull(),
    key: text("key").notNull(),
    /** the document the first request created, null while it is in flight */
    documentId: uuid("document_id").references(() => document.id, {
      onDelete: "cascade",
    }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    uniqueIndex("idempotency_key_scope_idx").on(
      t.integration,
      t.organizationId,
      t.key,
    ),
  ],
);

export type Document = typeof document.$inferSelect;
export type ApiKey = typeof apiKey.$inferSelect;
export type IdempotencyKey = typeof idempotencyKey.$inferSelect;
export type Field = typeof field.$inferSelect;
export type Signer = typeof signer.$inferSelect;
export type SignatureEventRow = typeof signatureEvent.$inferSelect;
export type Template = typeof template.$inferSelect;
export type UserSignature = typeof userSignature.$inferSelect;

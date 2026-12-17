import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  spyOn,
  test,
} from "bun:test";
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { PDFDocument } from "pdf-lib";
import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";
import { createTestDb } from "../../test/testDb.ts";
import { createAccountExportRoutes } from "../accountExport/routes.ts";
import type { FieldCipher } from "../crypto/fieldCipher.ts";
import {
  createFieldCipher,
  fieldCipher,
  setFieldCipher,
} from "../crypto/fieldCipher.ts";
import type { Db } from "../db/client.ts";
import type { TemplateField } from "../db/schema.ts";
import { document, field, signatureEvent, signer } from "../db/schema.ts";
import { sendCompletionEmail } from "../email/completionEmail.ts";
import { events, notifications } from "../providers/index.ts";
import type { ServiceSigner } from "../signing/signerIdentity.ts";
import { generateSelfSignedPkcs12 } from "../signing/signerIdentity.ts";
import {
  createDraft,
  getDocumentDetailForOwner,
  getDocumentFileForOwner,
  getEditorDataForOwner,
  getSignerFillData,
  SensitiveRequiresAccountError,
  saveFields,
  sendOwnedDraft,
  signByToken,
} from "./documentService.ts";
import {
  downloadSealedSensitive,
  downloadWithCode,
  issueDownloadCode,
  revealSensitiveField,
  sensitiveFieldSummaries,
  signerDownloadNeedsCode,
} from "./sensitiveAccess.ts";
import { signNotices } from "./signNotices.ts";

const SSN = "123-45-6789";
const KEY = `1:${Buffer.alloc(32, 7).toString("base64")}`;
const EXPORT_KEY = "test-account-export-key-0123456789";
/** Creating, sending, and signing PDFs is slow under in-process Postgres */
const SLOW = 180_000;

const serviceSigner: ServiceSigner = {
  pkcs12: generateSelfSignedPkcs12({ commonName: "Signet" }),
  passphrase: "",
  commonName: "Signet",
  ephemeral: true,
};

let db: Db;
let pdf: Uint8Array;
let previousCipher: FieldCipher;
let owner: string;
let workspace: string;

const blankPdf = async () => {
  const doc = await PDFDocument.create();
  doc.addPage([612, 792]);
  return doc.save();
};

/** Every text string drawn in a PDF, joined, to look for a stamped value */
const pdfText = async (bytes: Uint8Array): Promise<string> => {
  const loaded = await getDocument({ data: bytes.slice() }).promise;
  let out = "";
  for (let i = 1; i <= loaded.numPages; i++) {
    const content = await (await loaded.getPage(i)).getTextContent();
    out += content.items.map((it) => ("str" in it ? it.str : "")).join("");
  }
  return out.replace(/\s+/g, "");
};

const tinField = (role: number): TemplateField => ({
  type: "text",
  page: 1,
  x: 300,
  y: 400,
  width: 158,
  height: 24,
  role,
  required: true,
  sensitive: true,
  format: "ssn",
});

const signatureField = (role: number, y: number): TemplateField => ({
  type: "signature",
  page: 1,
  x: 72,
  y,
  width: 200,
  height: 20,
  role,
  required: true,
});

/** A sent workspace document whose first signer fills an SSN */
const sendSensitive = async (signers = 1) => {
  const draft = await createDraft(db, {
    name: "W-9",
    pdf,
    ownerId: owner,
    ownerEmail: "owner@example.com",
    organizationId: workspace,
    signers: [
      { name: "Ada Payee", email: "ada@example.com" },
      ...(signers > 1 ? [{ name: "Bea Owner", email: "bea@example.com" }] : []),
    ],
    fields: [
      tinField(0),
      signatureField(0, 200),
      ...(signers > 1 ? [signatureField(1, 120)] : []),
    ],
  });
  const sent = await sendOwnedDraft(db, draft.id, owner, [workspace]);
  if (!sent) throw new Error("not sent");
  const tokens = sent.signers.map((s) => s.signToken);
  const [tin] = await db
    .select()
    .from(field)
    .where(eq(field.documentId, draft.id))
    .then((rows) => rows.filter((r) => r.sensitive));
  if (!tin) throw new Error("no tin field");
  return { id: draft.id, tokens, tinId: tin.id };
};

const sign = (token: string, values: Record<string, string> = {}) =>
  signByToken(db, serviceSigner, token, "Ada Payee", {
    consent: true,
    textValues: values,
  });

const member = (
  over: Partial<Parameters<typeof revealSensitiveField>[3]> = {},
) => ({
  sub: owner,
  email: "owner@example.com",
  workspaceIds: [workspace],
  interactive: true,
  ...over,
});

let emitted: unknown[] = [];
let emitSpy: ReturnType<typeof spyOn> | null = null;
let mailSpy: ReturnType<typeof spyOn> | null = null;

beforeAll(async () => {
  db = await createTestDb();
  pdf = await blankPdf();
  previousCipher = fieldCipher();
});

beforeEach(async () => {
  setFieldCipher(createFieldCipher(KEY));
  await db.delete(signatureEvent);
  await db.delete(field);
  await db.delete(signer);
  await db.delete(document);
  owner = randomUUID();
  workspace = randomUUID();
  emitted = [];
  emitSpy = spyOn(events, "emit").mockImplementation(async (event) => {
    emitted.push(event);
    return undefined as never;
  });
  mailSpy = spyOn(notifications, "sendEmail").mockImplementation(
    async () => ({ success: true }) as never,
  );
});

afterEach(() => {
  emitSpy?.mockRestore();
  mailSpy?.mockRestore();
  setFieldCipher(previousCipher);
});

describe("sensitive fields", () => {
  test(
    "seals the value at rest and shows only its mask",
    async () => {
      const doc = await sendSensitive();
      const result = await sign(doc.tokens[0] as string, {
        [doc.tinId]: "123456789",
      });
      expect(result.ok).toBe(true);

      const [row] = await db
        .select()
        .from(field)
        .where(eq(field.id, doc.tinId));
      expect(row?.value).toBe("***-**-6789");
      expect(row?.valueKeyVersion).toBe(1);
      expect(row?.valueEncrypted).toBeString();
      expect(row?.valueEncrypted).not.toContain("6789");
      expect(
        fieldCipher().decrypt(
          {
            ciphertext: row?.valueEncrypted ?? "",
            keyVersion: row?.valueKeyVersion ?? 0,
          },
          doc.tinId,
        ),
      ).toBe(SSN);

      // no API response the sender or signer reads carries the value
      const detail = await getDocumentDetailForOwner(db, doc.id, owner, [
        workspace,
      ]);
      const summaries = await sensitiveFieldSummaries(db, doc.id);
      const editor = await getEditorDataForOwner(db, doc.id, owner, [
        workspace,
      ]);
      const fill = await getSignerFillData(db, doc.tokens[0] as string);
      expect(summaries).toEqual([
        {
          id: doc.tinId,
          format: "ssn",
          signer: "Ada Payee",
          masked: "***-**-6789",
        },
      ]);
      const responses = JSON.stringify({ detail, summaries, editor, fill });
      expect(responses).not.toContain(SSN);
      expect(responses).not.toContain("123456789");
      expect(responses).not.toContain(row?.valueEncrypted ?? "unset");
      expect(fill?.sensitive).toBe(true);
    },
    SLOW,
  );

  test(
    "puts the value on the sealed PDF and only the mask on a preview",
    async () => {
      const doc = await sendSensitive(2);
      await sign(doc.tokens[0] as string, { [doc.tinId]: SSN });

      const preview = await getDocumentFileForOwner(db, doc.id, owner, [
        workspace,
      ]);
      expect(preview?.signed).toBe(false);
      const previewText = await pdfText(preview?.bytes ?? new Uint8Array());
      expect(previewText).toContain("***-**-6789");
      expect(previewText).not.toContain(SSN);

      await signByToken(
        db,
        serviceSigner,
        doc.tokens[1] as string,
        "Bea Owner",
        {
          consent: true,
        },
      );
      const sealed = await downloadSealedSensitive(db, doc.id, member());
      expect(sealed.ok).toBe(true);
      if (!sealed.ok) return;
      expect(await pdfText(sealed.bytes)).toContain(SSN);
    },
    SLOW,
  );

  test(
    "refuses a value that does not match the format",
    async () => {
      const doc = await sendSensitive();
      const result = await sign(doc.tokens[0] as string, {
        [doc.tinId]: "12345",
      });
      expect(result).toMatchObject({
        ok: false,
        error: "invalid_format",
        fields: [doc.tinId],
      });
      const [row] = await db
        .select()
        .from(field)
        .where(eq(field.id, doc.tinId));
      expect(row?.valueEncrypted).toBeNull();
    },
    SLOW,
  );

  test(
    "never stores a value when no field key is configured",
    async () => {
      const doc = await sendSensitive();
      setFieldCipher(createFieldCipher(undefined));
      const result = await sign(doc.tokens[0] as string, { [doc.tinId]: SSN });
      expect(result).toMatchObject({
        ok: false,
        error: "sensitive_fields_unavailable",
      });
    },
    SLOW,
  );

  test(
    "satisfies a required either/or group with any one field",
    async () => {
      const draft = await createDraft(db, {
        name: "W-9",
        pdf,
        ownerId: owner,
        organizationId: workspace,
        signers: [{ name: "Ada Payee", email: "ada@example.com" }],
        fields: [
          { ...tinField(0), groupId: "tin" },
          { ...tinField(0), y: 340, format: "ein", groupId: "tin" },
          signatureField(0, 200),
        ],
      });
      const sent = await sendOwnedDraft(db, draft.id, owner, [workspace]);
      const token = sent?.signers[0]?.signToken as string;
      const tins = (
        await db.select().from(field).where(eq(field.documentId, draft.id))
      ).filter((f) => f.sensitive);
      const ein = tins.find((f) => f.format === "ein");

      expect((await sign(token, {})).error).toBe("missing_required");
      const result = await sign(token, { [ein?.id as string]: "12-3456789" });
      expect(result.ok).toBe(true);
      const [row] = await db
        .select()
        .from(field)
        .where(eq(field.id, ein?.id as string));
      expect(row?.value).toBe("**-***6789");
    },
    SLOW,
  );

  test("refuses a sensitive field on a draft without an account", async () => {
    const draft = await createDraft(db, {
      name: "Anonymous",
      pdf,
      signers: [{ name: "Ada", email: "ada@example.com" }],
      fields: [],
    });
    await expect(
      saveFields(db, draft.id, draft.manageToken, [
        {
          signerId: null,
          type: "text",
          page: 1,
          x: 1,
          y: 1,
          width: 100,
          height: 20,
          sensitive: true,
          format: "ssn",
        },
      ]),
    ).rejects.toBeInstanceOf(SensitiveRequiresAccountError);
  });
});

describe("revealing a sensitive value", () => {
  test(
    "shows the value to a workspace member and records the reveal",
    async () => {
      const doc = await sendSensitive();
      await sign(doc.tokens[0] as string, { [doc.tinId]: SSN });

      const result = await revealSensitiveField(
        db,
        doc.id,
        doc.tinId,
        member(),
      );
      expect(result).toEqual({ ok: true, value: SSN });

      const events = await db
        .select()
        .from(signatureEvent)
        .where(eq(signatureEvent.documentId, doc.id));
      const reveal = events.find((e) => e.type === "field.revealed");
      expect(reveal?.data).toEqual({
        by: "owner@example.com",
        field: doc.tinId,
        format: "ssn",
      });
      expect(JSON.stringify(events.map((e) => e.data))).not.toContain(SSN);
    },
    SLOW,
  );

  test(
    "refuses API keys, integrations, and anyone outside the workspace",
    async () => {
      const doc = await sendSensitive();
      await sign(doc.tokens[0] as string, { [doc.tinId]: SSN });

      expect(
        await revealSensitiveField(
          db,
          doc.id,
          doc.tinId,
          member({ interactive: false }),
        ),
      ).toEqual({ ok: false, error: "interactive_session_required" });
      expect(
        await revealSensitiveField(
          db,
          doc.id,
          doc.tinId,
          member({ workspaceIds: [randomUUID()] }),
        ),
      ).toEqual({ ok: false, error: "not_found" });
      // the sender who has left the workspace no longer sees it either
      expect(
        await revealSensitiveField(
          db,
          doc.id,
          doc.tinId,
          member({ workspaceIds: [] }),
        ),
      ).toEqual({ ok: false, error: "not_found" });
      const events = await db
        .select()
        .from(signatureEvent)
        .where(eq(signatureEvent.documentId, doc.id));
      expect(events.some((e) => e.type === "field.revealed")).toBe(false);
    },
    SLOW,
  );
});

describe("the signed copy of a sensitive document", () => {
  test(
    "needs a fresh emailed code for each signer download, each recorded",
    async () => {
      const doc = await sendSensitive();
      const token = doc.tokens[0] as string;
      await sign(token, { [doc.tinId]: SSN });
      expect(await signerDownloadNeedsCode(db, token)).toBe(true);

      expect((await downloadWithCode(db, token, "000000")).ok).toBe(false);
      const issued = await issueDownloadCode(db, token);
      expect(issued).toEqual({ ok: true, maskedEmail: "ad***@example.com" });
      const codeMail = mailSpy?.mock.calls.at(-1)?.[0] as { body: string };
      const code = /\b(\d{6})\b/.exec(codeMail.body)?.[1] as string;

      expect((await downloadWithCode(db, token, "999999")).ok).toBe(false);
      const download = await downloadWithCode(db, token, code);
      expect(download.ok).toBe(true);
      // a code works once
      expect(await downloadWithCode(db, token, code)).toEqual({
        ok: false,
        error: "no_code",
      });

      const events = await db
        .select()
        .from(signatureEvent)
        .where(eq(signatureEvent.documentId, doc.id));
      expect(
        events
          .filter((e) => e.type === "document.downloaded")
          .map((e) => e.data),
      ).toEqual([{ signer: "Ada Payee", via: "email_otp" }]);
    },
    SLOW,
  );

  test(
    "records each member download and refuses keys and integrations",
    async () => {
      const doc = await sendSensitive();
      await sign(doc.tokens[0] as string, { [doc.tinId]: SSN });

      expect(
        (
          await downloadSealedSensitive(
            db,
            doc.id,
            member({ interactive: false }),
          )
        ).ok,
      ).toBe(false);
      expect((await downloadSealedSensitive(db, doc.id, member())).ok).toBe(
        true,
      );
      const events = await db
        .select()
        .from(signatureEvent)
        .where(eq(signatureEvent.documentId, doc.id));
      expect(
        events
          .filter((e) => e.type === "document.downloaded")
          .map((e) => e.data),
      ).toEqual([{ by: "owner@example.com", via: "account" }]);
    },
    SLOW,
  );

  test("is never attached to a completion email", async () => {
    await sendCompletionEmail(
      {
        to: "ada@example.com",
        recipientName: "Ada",
        documentName: "W-9",
        downloadUrl: "https://signet.example/sign/t",
        protected: true,
      },
      { signedPdf: new Uint8Array([1, 2, 3]), certificatePdf: null },
    );
    expect(mailSpy).toHaveBeenCalledTimes(1);
    const sent = mailSpy?.mock.calls[0]?.[0] as {
      attachments?: unknown;
      body: string;
    };
    expect(sent.attachments).toBeUndefined();
    expect(sent.body).toContain("not attached");
  });

  test("marks every completion notice of a sensitive document protected", () => {
    const notices = signNotices(
      {
        ok: true,
        documentId: "doc-1",
        completed: true,
        completion: {
          documentName: "W-9",
          ownerEmail: "owner@example.com",
          signers: [{ name: "Ada", email: "ada@example.com", signToken: "t" }],
        },
      },
      "https://signet.example",
      { protected: true },
    );
    expect(notices).toHaveLength(2);
    for (const n of notices) {
      expect(n.kind).toBe("completion");
      if (n.kind === "completion") expect(n.email.protected).toBe(true);
    }
  });
});

describe("where a sensitive value never goes", () => {
  test(
    "is absent from every event and from the account export",
    async () => {
      const doc = await sendSensitive();
      await sign(doc.tokens[0] as string, { [doc.tinId]: SSN });
      await revealSensitiveField(db, doc.id, doc.tinId, member());
      const [row] = await db
        .select()
        .from(field)
        .where(eq(field.id, doc.tinId));

      expect(emitted.length).toBeGreaterThan(0);
      const eventText = JSON.stringify(emitted);
      expect(eventText).not.toContain(SSN);
      expect(eventText).not.toContain("123456789");
      expect(eventText).not.toContain(row?.valueEncrypted ?? "unset");

      const routes = createAccountExportRoutes({
        getDb: () => db,
        serviceKey: () => EXPORT_KEY,
      });
      const response = await routes.handle(
        new Request(
          `http://localhost/account-export/${owner}?personalWorkspaceId=${workspace}`,
          { headers: { authorization: `Bearer ${EXPORT_KEY}` } },
        ),
      );
      expect(response.status).toBe(200);
      const archive = await response.text();
      expect(archive).toContain(doc.id);
      expect(archive).toContain("***-**-6789");
      expect(archive).not.toContain(SSN);
      expect(archive).not.toContain(row?.valueEncrypted ?? "unset");
    },
    SLOW,
  );
});

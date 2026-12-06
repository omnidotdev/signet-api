import { beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { PDFDocument, StandardFonts } from "pdf-lib";
import { createTestDb } from "../../test/testDb.ts";
import { createApiKey } from "../auth/apiKeys.ts";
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
import {
  createMultiSignerRequest,
  signByToken,
} from "../documents/documentService.ts";
import type { ServiceSigner } from "../signing/signerIdentity.ts";
import { generateSelfSignedPkcs12 } from "../signing/signerIdentity.ts";
import { createAccountExportRoutes } from "./routes.ts";

const KEY = "test-account-export-key-0123456789";

const serviceSigner: ServiceSigner = {
  pkcs12: generateSelfSignedPkcs12({ commonName: "Signet" }),
  passphrase: "",
  commonName: "Signet",
  ephemeral: true,
};

let db: Db;
let pdf: Uint8Array;
let userId: string;
let workspaceId: string;

const blankPdf = async (): Promise<Uint8Array> => {
  const doc = await PDFDocument.create();
  const page = doc.addPage([612, 792]);
  const font = await doc.embedFont(StandardFonts.Helvetica);
  page.drawText("Signature: ______", { x: 72, y: 120, size: 12, font });
  return doc.save();
};

// One migrated database for the file (migrating is slow); each test starts
// from empty tables
beforeAll(async () => {
  db = await createTestDb();
  pdf = await blankPdf();
});

beforeEach(async () => {
  await db.delete(signatureEvent);
  await db.delete(field);
  await db.delete(signer);
  await db.delete(document);
  await db.delete(apiKey);
  await db.delete(template);
  await db.delete(userSignature);
  userId = randomUUID();
  workspaceId = randomUUID();
});

/** The export routes with `key` configured (null for unset) */
const routes = (key: string | null, getDb = () => db) =>
  createAccountExportRoutes({ getDb, serviceKey: () => key ?? undefined });

const exportRequest = (
  path: string,
  headers: Record<string, string> = { authorization: `Bearer ${KEY}` },
  key: string | null = KEY,
) => routes(key).handle(new Request(`http://localhost${path}`, { headers }));

/** A response's JSON, untyped like any parsed archive */
const readJson = async (response: Response) =>
  JSON.parse(await response.text());

/** Creating, sending, and signing PDFs is slow under in-process Postgres */
const SLOW = 180_000;

const exportFor = (id: string, workspace?: string) =>
  exportRequest(
    `/account-export/${id}${workspace ? `?personalWorkspaceId=${workspace}` : ""}`,
  );

describe("authentication", () => {
  test("refuses every call while the key is unset (503)", async () => {
    const path = `/account-export/${userId}`;
    const headers = { authorization: `Bearer ${KEY}` };

    const unset = await exportRequest(path, headers, null);
    expect(unset.status).toBe(503);
    expect(await readJson(unset)).toEqual({
      error: "Account export is unavailable",
    });
    expect((await exportRequest(path, headers, "  ")).status).toBe(503);
  });

  test("refuses a missing or wrong key (401)", async () => {
    const path = `/account-export/${userId}`;

    expect((await exportRequest(path, {})).status).toBe(401);
    for (const authorization of [
      `Bearer ${KEY}x`,
      `Basic ${KEY}`,
      KEY,
      "Bearer ",
    ]) {
      expect((await exportRequest(path, { authorization })).status).toBe(401);
    }
  });

  test(
    "refuses the person's own API key and the app's service headers",
    async () => {
      const created = await createApiKey(db, { sub: userId }, "CI");
      if (!created.ok) throw new Error("no key");

      const path = `/account-export/${userId}`;

      expect(
        (
          await exportRequest(path, {
            authorization: `Bearer ${created.key.secret}`,
          })
        ).status,
      ).toBe(401);
      expect(
        (
          await exportRequest(path, {
            "x-signet-service-key": KEY,
            "x-signet-owner-id": userId,
          })
        ).status,
      ).toBe(401);
    },
    SLOW,
  );

  test("refuses ids that are not UUIDs (400)", async () => {
    expect((await exportFor("not-a-uuid")).status).toBe(400);
    expect((await exportFor(userId, "org-1")).status).toBe(400);
  });

  test("answers a database failure with a generic 500", async () => {
    const failing = routes(KEY, () => {
      throw new Error("connect ECONNREFUSED signet-db-rw:5432");
    });

    const response = await failing.handle(
      new Request(`http://localhost/account-export/${userId}`, {
        headers: { authorization: `Bearer ${KEY}` },
      }),
    );

    expect(response.status).toBe(500);
    expect(await response.text()).not.toContain("ECONNREFUSED");
  });
});

describe("content", () => {
  test("lists a person with nothing stored", async () => {
    const response = await exportFor(userId);

    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("application/json");

    const body = await readJson(response);

    expect(body.product).toBe("Signet");
    expect(new Date(body.exportedAt).toISOString()).toBe(body.exportedAt);
    expect(body.user).toEqual({
      id: userId,
      savedSignature: null,
      templates: [],
      apiKeys: [],
      documents: [],
    });
    expect(body.documentsSentToYou).toBeNull();
    expect(body.workspace).toBeNull();
    expect(body.notIncluded.length).toBeGreaterThan(0);
    for (const entry of body.notIncluded) {
      expect(Object.keys(entry).sort()).toEqual(["how", "what"]);
    }
  });

  test(
    "lists documents sent to a verified address with only the person's part",
    async () => {
      const sender = randomUUID();
      const request = await createMultiSignerRequest(db, {
        name: "Offer Letter",
        pdf,
        signers: [
          { name: "Me", email: "Me@Example.com" },
          { name: "Other Signer", email: "other@example.com" },
        ],
        ownerId: sender,
        ownerEmail: "hr@example.org",
        senderName: "HR",
        organizationId: randomUUID(),
      });
      const [me] = request.signers;
      if (!me) throw new Error("no signer");
      const signed = await signByToken(db, serviceSigner, me.signToken, "Me", {
        consent: true,
        actor: { ip: "203.0.113.9", userAgent: "TestBrowser/1.0" },
      });
      expect(signed.ok).toBe(true);
      // A draft never went to anyone
      await createMultiSignerRequest(db, {
        name: "Unsent Draft",
        pdf,
        signers: [{ name: "Me", email: "me@example.com" }],
        ownerId: sender,
        draft: true,
      });

      const exportWith = (email?: string) =>
        exportRequest(`/account-export/${userId}`, {
          authorization: `Bearer ${KEY}`,
          ...(email === undefined ? {} : { "x-account-email": email }),
        });

      const text = await (await exportWith("me@example.com")).text();
      const body = JSON.parse(text);

      expect(body.documentsSentToYou).toHaveLength(1);
      const [sent] = body.documentsSentToYou;
      expect(sent.document).toMatchObject({
        id: request.id,
        name: "Offer Letter",
        sender: { email: "hr@example.org" },
      });
      expect(sent.you).toMatchObject({ name: "Me", status: "signed" });
      expect(sent.yourActivity.map((e: { type: string }) => e.type)).toContain(
        "document.signed",
      );
      // Other signers and every credential stay out
      expect(text).not.toContain("other@example.com");
      expect(text).not.toContain(me.signToken);
      expect(text).not.toContain("Unsent Draft");

      for (const email of [undefined, "", "not an address"]) {
        const withoutAddress = await readJson(await exportWith(email));
        expect(withoutAddress.documentsSentToYou).toBeNull();
      }
    },
    SLOW,
  );

  test("lists an empty personal workspace", async () => {
    const body = await readJson(await exportFor(userId, workspaceId));

    expect(body.workspace).toEqual({ id: workspaceId, documents: [] });
  });

  test(
    "exports the person's records and only their personal workspace, without secrets",
    async () => {
      const teamId = randomUUID();
      const strangerWorkspace = randomUUID();

      // A personal-workspace document, signed by one signer, with a second
      // signer behind an access code still to sign
      const request = await createMultiSignerRequest(db, {
        name: "Lease",
        pdf,
        signers: [
          { name: "Ada Lovelace", email: "ada@example.com" },
          {
            name: "Grace Hopper",
            email: "grace@example.com",
            accessCode: "ACCESS-4242",
          },
        ],
        ownerId: userId,
        ownerEmail: "owner@example.com",
        organizationId: workspaceId,
        message: "Please sign",
      });
      const [ada, grace] = request.signers;
      if (!ada || !grace) throw new Error("no signers");

      const signed = await signByToken(
        db,
        serviceSigner,
        ada.signToken,
        "Ada",
        {
          consent: true,
          actor: { ip: "203.0.113.7", userAgent: "TestBrowser/1.0" },
        },
      );
      expect(signed.ok).toBe(true);

      await db
        .update(signer)
        .set({
          signatureImage: "DRAWN-SIGNATURE-IMAGE-BASE64",
          otpCodeHash: "OTP-CODE-HASH-SECRET",
        })
        .where(eq(signer.signToken, grace.signToken));

      // A document sent outside any workspace, one in a team workspace, and a
      // stranger's
      const solo = await createMultiSignerRequest(db, {
        name: "Solo NDA",
        pdf,
        signers: [{ name: "Linus", email: "linus@example.com" }],
        ownerId: userId,
      });
      const team = await createMultiSignerRequest(db, {
        name: "Team Contract",
        pdf,
        signers: [{ name: "Team Signer" }],
        ownerId: userId,
        organizationId: teamId,
      });
      const stranger = await createMultiSignerRequest(db, {
        name: "Stranger Deal",
        pdf,
        signers: [{ name: "Someone Else", email: "else@example.com" }],
        ownerId: randomUUID(),
        organizationId: strangerWorkspace,
      });

      await db.insert(template).values({
        name: "Standard NDA",
        ownerId: userId,
        pdfBase64: "TEMPLATE-PDF-BASE64-SECRET",
        fields: [
          { type: "signature", page: 1, x: 1, y: 2, width: 3, height: 4 },
        ],
        roles: ["Client"],
      });
      await db.insert(userSignature).values({
        ownerId: userId,
        typedName: "Owner Name",
        image: "SAVED-SIGNATURE-IMAGE-BASE64",
        mode: "draw",
      });
      const created = await createApiKey(
        db,
        { sub: userId, organizationId: workspaceId },
        "CI key",
      );
      if (!created.ok) throw new Error("no key");
      const [keyRow] = await db.select().from(apiKey);

      const response = await exportFor(userId, workspaceId);

      expect(response.status).toBe(200);
      expect(response.headers.get("content-length")).toBeNull();

      const text = await response.text();
      const body = JSON.parse(text);

      // The person
      expect(body.user.savedSignature).toMatchObject({
        typedName: "Owner Name",
        mode: "draw",
        hasImage: true,
      });
      expect(body.user.templates).toMatchObject([
        {
          name: "Standard NDA",
          signerRoles: ["Client"],
          fields: [{ type: "signature", page: 1, role: 0, required: true }],
        },
      ]);
      expect(body.user.apiKeys).toEqual([
        expect.objectContaining({
          name: "CI key",
          workspaceId,
          revokedAt: null,
        }),
      ]);
      expect(body.user.documents.map((d: { name: string }) => d.name)).toEqual([
        "Solo NDA",
      ]);

      // The workspace
      expect(body.workspace.id).toBe(workspaceId);
      expect(body.workspace.documents).toHaveLength(1);

      const [lease] = body.workspace.documents;

      expect(lease).toMatchObject({
        id: request.id,
        name: "Lease",
        status: "sent",
        workspaceId,
        sender: { id: userId, email: "owner@example.com" },
        message: "Please sign",
        hasSignedPdf: false,
      });
      expect(lease.signers).toEqual([
        expect.objectContaining({
          name: "Ada Lovelace",
          email: "ada@example.com",
          status: "signed",
          accessCodeRequired: false,
        }),
        expect.objectContaining({
          name: "Grace Hopper",
          status: "pending",
          accessCodeRequired: true,
          hasSignatureImage: true,
          signedAt: null,
        }),
      ]);
      expect(Array.isArray(lease.fields)).toBe(true);

      const types = lease.auditTrail.map((e: { type: string }) => e.type);
      expect(types).toContain("document.created");
      expect(types).toContain("document.signed");
      const signedEvent = lease.auditTrail.find(
        (e: { type: string }) => e.type === "document.signed",
      );
      expect(signedEvent.data).toMatchObject({
        ip: "203.0.113.7",
        userAgent: "TestBrowser/1.0",
      });
      for (const [i, event] of lease.auditTrail.entries()) {
        expect(event.index).toBe(i);
        if (i > 0) expect(event.prevHash).toBe(lease.auditTrail[i - 1].hash);
      }

      // Nothing of a team workspace or a stranger
      expect(text).not.toContain(team.id);
      expect(text).not.toContain("Team Contract");
      expect(text).not.toContain(stranger.id);
      expect(text).not.toContain("else@example.com");

      // No credentials, signed links, or file bytes
      const [leaseRow] = await db
        .select()
        .from(document)
        .where(eq(document.id, request.id));
      const [soloRow] = await db
        .select()
        .from(document)
        .where(eq(document.id, solo.id));
      const secrets = [
        KEY,
        ada.signToken,
        grace.signToken,
        request.manageToken,
        solo.manageToken,
        "ACCESS-4242",
        "OTP-CODE-HASH-SECRET",
        "DRAWN-SIGNATURE-IMAGE-BASE64",
        "SAVED-SIGNATURE-IMAGE-BASE64",
        "TEMPLATE-PDF-BASE64-SECRET",
        created.key.secret,
        keyRow?.keyHash ?? "missing",
        keyRow?.prefix ?? "missing",
        leaseRow?.originalPdf.slice(100, 160) ?? "missing",
        soloRow?.originalPdf.slice(100, 160) ?? "missing",
        "/sign/",
      ];
      for (const secret of secrets) expect(text).not.toContain(secret);
    },
    SLOW,
  );

  test(
    "marks a fully signed document's sealed PDF without carrying it",
    async () => {
      const request = await createMultiSignerRequest(db, {
        name: "Done Deal",
        pdf,
        signers: [{ name: "Ada", email: "ada@example.com" }],
        ownerId: userId,
        organizationId: workspaceId,
      });
      const token = request.signers[0]?.signToken ?? "";
      expect(
        (await signByToken(db, serviceSigner, token, "Ada", { consent: true }))
          .ok,
      ).toBe(true);

      const text = await (await exportFor(userId, workspaceId)).text();
      const [doc] = JSON.parse(text).workspace.documents;

      expect(doc).toMatchObject({ status: "completed", hasSignedPdf: true });
      expect(doc.auditTrail.map((e: { type: string }) => e.type)).toContain(
        "document.completed",
      );

      const [row] = await db
        .select({ signedPdf: document.signedPdf })
        .from(document)
        .where(eq(document.id, request.id));
      expect(row?.signedPdf?.length).toBeGreaterThan(100);
      expect(text).not.toContain(row?.signedPdf?.slice(200, 260) ?? "missing");
    },
    SLOW,
  );
});

describe("streaming", () => {
  test(
    "streams valid JSON over many pages, in order, without a length",
    async () => {
      const count = 250;
      // Shares one creation time across many rows, so paging leans on the id
      // tiebreak and on microseconds a millisecond Date would lose
      const rows = Array.from({ length: count }, (_, i) => ({
        name: `Doc ${String(i).padStart(3, "0")}`,
        contentHash: "hash",
        originalPdf: "PDF-BYTES",
        manageToken: `manage-${i}`,
        ownerId: userId,
        organizationId: workspaceId,
        createdAt: new Date(Date.UTC(2026, 0, 1, 0, 0, Math.floor(i / 10))),
      }));
      await db.insert(document).values(rows);
      // Microsecond-apart rows within one millisecond
      await db.execute(
        sql`update document set created_at = created_at + (random() * interval '900 microseconds') where name like 'Doc 1%'`,
      );

      const response = await exportFor(userId, workspaceId);

      expect(response.status).toBe(200);
      expect(response.headers.get("content-length")).toBeNull();

      const reader = response.body!.getReader();
      const decoder = new TextDecoder();
      let text = "";

      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        text += decoder.decode(value, { stream: true });
      }

      const docs = JSON.parse(text).workspace.documents as Array<{
        id: string;
        createdAt: string;
      }>;

      expect(docs).toHaveLength(count);
      expect(new Set(docs.map((d) => d.id)).size).toBe(count);
      for (let i = 1; i < docs.length; i++) {
        expect(docs[i]!.createdAt >= docs[i - 1]!.createdAt).toBe(true);
      }
      expect(text).not.toContain("manage-");
    },
    SLOW,
  );
});

import { beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { PDFDocument } from "pdf-lib";
import { createTestDb } from "../../test/testDb.ts";
import { createFieldCipher, setFieldCipher } from "../crypto/fieldCipher.ts";
import type { Db } from "../db/client.ts";
import { document, field, signer } from "../db/schema.ts";
import { builtinTemplate } from "./builtinTemplates.ts";
import { parseCoverText, renderCoverPages } from "./coverPages.ts";
import {
  createDraftFromTemplate,
  listTemplates,
  sendTemplate,
} from "./templateService.ts";

/** Creating and sending documents is slow under in-process Postgres */
const SLOW = 120_000;

let db: Db;

beforeAll(async () => {
  db = await createTestDb();
  setFieldCipher(
    createFieldCipher(`1:${Buffer.alloc(32, 3).toString("base64")}`),
  );
});

const AGREEMENT = `# Partner agreement

You earn **15%** on every sale your code brings.

## Payments

- Paid monthly once you reach the minimum
- Your W-9 must be on file

1. Share your code
2. Get paid`;

describe("built-in W-9 template", () => {
  test("is the official form without its own fillable fields", async () => {
    const w9 = builtinTemplate("w9");
    expect(w9?.name).toBe("W-9 (Request for Taxpayer Identification Number)");
    const doc = await PDFDocument.load((await w9?.pdf()) ?? new Uint8Array());
    expect(doc.getPageCount()).toBe(6);
    expect(doc.getForm().getFields()).toHaveLength(0);
  });

  test("asks for an SSN or an EIN as sensitive fields, plus a signature and date", () => {
    const fields = builtinTemplate("w9")?.fields ?? [];
    const tin = fields.filter((f) => f.sensitive);
    expect(tin.map((f) => f.format).sort()).toEqual(["ein", "ssn"]);
    expect(tin.every((f) => f.groupId === "w9-tin" && f.required)).toBe(true);
    expect(fields.filter((f) => f.groupId === "w9-3a")).toHaveLength(7);
    expect(fields.some((f) => f.type === "signature" && f.required)).toBe(true);
    expect(fields.some((f) => f.type === "date")).toBe(true);
    expect(fields.every((f) => f.page === 1 && (f.role ?? 0) === 0)).toBe(true);
  });

  test("is listed first for every account", async () => {
    const list = await listTemplates(db, randomUUID());
    expect(list[0]).toMatchObject({
      id: "w9",
      builtIn: true,
      roles: ["Payee"],
    });
  });

  test(
    "starts a draft whose sensitive fields carry over",
    async () => {
      const result = await createDraftFromTemplate(
        db,
        "w9",
        randomUUID(),
        [{ name: "Ada", email: "ada@example.com" }],
        undefined,
        randomUUID(),
      );
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      const rows = await db
        .select()
        .from(field)
        .where(eq(field.documentId, result.draft.id));
      expect(
        rows
          .filter((r) => r.sensitive)
          .map((r) => r.format)
          .sort(),
      ).toEqual(["ein", "ssn"]);
    },
    SLOW,
  );
});

describe("cover pages", () => {
  test("reads the markdown subset", () => {
    expect(parseCoverText(AGREEMENT)).toEqual([
      { kind: "heading", level: 1, text: "Partner agreement" },
      {
        kind: "paragraph",
        text: "You earn 15% on every sale your code brings.",
        runs: [
          { text: "You earn ", style: "regular" },
          { text: "15%", style: "bold" },
          { text: " on every sale your code brings.", style: "regular" },
        ],
      },
      { kind: "heading", level: 2, text: "Payments" },
      {
        kind: "item",
        marker: "•",
        text: "Paid monthly once you reach the minimum",
        runs: [
          { text: "Paid monthly once you reach the minimum", style: "regular" },
        ],
      },
      {
        kind: "item",
        marker: "•",
        text: "Your W-9 must be on file",
        runs: [{ text: "Your W-9 must be on file", style: "regular" }],
      },
      {
        kind: "item",
        marker: "1.",
        text: "Share your code",
        runs: [{ text: "Share your code", style: "regular" }],
      },
      {
        kind: "item",
        marker: "2.",
        text: "Get paid",
        runs: [{ text: "Get paid", style: "regular" }],
      },
    ]);
  });

  test("flows long text over pages and ends with a signature line", async () => {
    const long = Array.from(
      { length: 120 },
      (_, i) => `Clause ${i}: ${"terms ".repeat(30)}`,
    ).join("\n\n");
    const cover = await renderCoverPages("Agreement ✓ “quoted”", long);
    expect(cover.pageCount).toBeGreaterThan(1);
    expect(cover.fields.map((f) => [f.type, f.page])).toEqual([
      ["signature", cover.pageCount],
      ["date", cover.pageCount],
    ]);
  });

  test("ends with a labeled signature and date line for each party", async () => {
    const cover = await renderCoverPages("Agreement", AGREEMENT, [
      { label: "Ada Payee", role: 0 },
      { label: "Acme LLC, by Bea Owner", role: 1 },
    ]);
    expect(cover.fields.map((f) => [f.type, f.role])).toEqual([
      ["signature", 0],
      ["date", 0],
      ["signature", 1],
      ["date", 1],
    ]);
    const [first, , second] = cover.fields;
    expect((second?.y ?? 0) < (first?.y ?? 0)).toBe(true);
  });
});

describe("sending a template with a cover document", () => {
  test(
    "puts the agreement first and moves the template's fields after it",
    async () => {
      const ownerId = randomUUID();
      const organizationId = randomUUID();
      const result = await sendTemplate(db, {
        templateId: "w9",
        ownerId,
        ownerEmail: "owner@example.com",
        ownerName: "Bea Owner",
        organizationId,
        workspaceIds: [organizationId],
        signers: [{ name: "Ada Payee", email: "ada@example.com" }],
        name: "Acme partner onboarding",
        verification: "email_otp",
        cover: { title: "Acme partner agreement", text: AGREEMENT },
        draft: true,
      });
      expect(result).toMatchObject({ ok: true, status: "draft", sent: null });
      if (!result.ok) return;

      const [doc] = await db
        .select()
        .from(document)
        .where(eq(document.id, result.documentId));
      expect(doc?.name).toBe("Acme partner onboarding");
      expect(doc?.organizationId).toBe(organizationId);
      expect(doc?.verificationLevel).toBe("email_otp");

      const rows = await db
        .select()
        .from(field)
        .where(eq(field.documentId, result.documentId));
      const signatures = rows.filter((r) => r.type === "signature");
      // one signature on the agreement (page 1), one on the W-9 (page 2)
      expect(signatures.map((r) => r.page).sort()).toEqual([1, 2]);
      expect(rows.filter((r) => r.sensitive).every((r) => r.page === 2)).toBe(
        true,
      );
    },
    SLOW,
  );

  test(
    "sends it and hands back who to email",
    async () => {
      const ownerId = randomUUID();
      const result = await sendTemplate(db, {
        templateId: "w9",
        ownerId,
        workspaceIds: [],
        signers: [{ name: "Ada Payee", email: "ada@example.com" }],
      });
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(result.status).toBe("sent");
      expect(result.sent?.signers.map((s) => s.email)).toEqual([
        "ada@example.com",
      ]);
    },
    SLOW,
  );

  test(
    "lets the sender countersign the agreement last, never the W-9",
    async () => {
      const ownerId = randomUUID();
      const organizationId = randomUUID();
      const result = await sendTemplate(db, {
        templateId: "w9",
        ownerId,
        ownerEmail: "bea@acme.example",
        ownerName: "Bea Owner",
        organizationId,
        workspaceIds: [organizationId],
        signers: [{ name: "Ada Payee", email: "ada@example.com" }],
        cover: { title: "Acme partner agreement", text: AGREEMENT },
        countersign: { label: "Acme LLC, by Bea Owner" },
      });
      expect(result.ok).toBe(true);
      if (!result.ok) return;

      // only the partner is emailed now; the sender's turn comes after
      expect(result.sent?.signers.map((s) => [s.email, s.active])).toEqual([
        ["ada@example.com", true],
        ["bea@acme.example", false],
      ]);

      const [doc] = await db
        .select()
        .from(document)
        .where(eq(document.id, result.documentId));
      expect(doc?.signingMode).toBe("sequential");

      const signers = await db
        .select()
        .from(signer)
        .where(eq(signer.documentId, result.documentId));
      const partner = signers.find((s) => s.orderIndex === 0);
      const owner = signers.find((s) => s.orderIndex === 1);
      expect(partner?.email).toBe("ada@example.com");
      expect(owner).toMatchObject({
        name: "Bea Owner",
        email: "bea@acme.example",
      });

      const rows = await db
        .select()
        .from(field)
        .where(eq(field.documentId, result.documentId));
      const ownerFields = rows.filter((r) => r.signerId === owner?.id);
      // a signature and a date on the agreement, nothing on the W-9
      expect(ownerFields.map((r) => [r.type, r.page]).sort()).toEqual([
        ["date", 1],
        ["signature", 1],
      ]);
      expect(
        rows
          .filter((r) => r.page === 2)
          .every((r) => r.signerId === partner?.id),
      ).toBe(true);
    },
    SLOW,
  );

  test("refuses a countersign without a cover, a label, or the sender's email", async () => {
    const base = {
      templateId: "w9",
      ownerId: randomUUID(),
      ownerEmail: "bea@acme.example",
      workspaceIds: [],
      signers: [{ name: "Ada", email: "ada@example.com" }],
      cover: { title: "Agreement", text: AGREEMENT },
      countersign: { label: "Acme LLC, by Bea Owner" },
    };
    expect(await sendTemplate(db, { ...base, cover: undefined })).toEqual({
      ok: false,
      error: "invalid_countersign",
    });
    expect(
      await sendTemplate(db, { ...base, countersign: { label: " " } }),
    ).toEqual({ ok: false, error: "invalid_countersign" });
    expect(await sendTemplate(db, { ...base, ownerEmail: undefined })).toEqual({
      ok: false,
      error: "invalid_countersign",
    });
  });

  test("refuses a signer without an email, a bad cover, or an unknown template", async () => {
    const base = {
      templateId: "w9",
      ownerId: randomUUID(),
      workspaceIds: [],
      signers: [{ name: "Ada", email: "ada@example.com" }],
    };
    expect(
      await sendTemplate(db, {
        ...base,
        signers: [{ name: "Ada", email: "" }],
      }),
    ).toEqual({ ok: false, error: "invalid_signers" });
    expect(await sendTemplate(db, { ...base, signers: [] })).toEqual({
      ok: false,
      error: "signers_for_each_role",
    });
    expect(
      await sendTemplate(db, { ...base, cover: { title: "", text: "x" } }),
    ).toEqual({ ok: false, error: "invalid_cover" });
    expect(
      await sendTemplate(db, { ...base, templateId: randomUUID() }),
    ).toEqual({ ok: false, error: "not_found" });
  });
});

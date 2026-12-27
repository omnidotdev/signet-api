import { beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { createTestDb } from "../../test/testDb.ts";
import { parseIntegrationKeys } from "../auth/integrations.ts";
import type { Db } from "../db/client.ts";
import {
  document,
  idempotencyKey,
  signatureEvent,
  signer,
} from "../db/schema.ts";
import {
  bindIdempotencyKey,
  claimIdempotencyKey,
  findIdempotentDocument,
  IDEMPOTENCY_WINDOW_MS,
  IN_FLIGHT_MS,
  isValidIdempotencyKey,
  releaseIdempotencyKey,
} from "./idempotency.ts";
import { createIntegrationRoutes } from "./integrationRoutes.ts";

let db: Db;

beforeAll(async () => {
  db = await createTestDb();
});

const SECRET = "m".repeat(48);

/** A document row in a workspace, with two signers in order */
const insertDocument = async (
  organizationId: string,
  status = "sent",
): Promise<string> => {
  const [doc] = await db
    .insert(document)
    .values({
      name: "Partner onboarding",
      status,
      contentHash: "hash",
      originalPdf: "",
      manageToken: randomUUID(),
      organizationId,
      signingMode: "sequential",
    })
    .returning({ id: document.id });
  if (!doc) throw new Error("document not inserted");
  await db.insert(signer).values([
    {
      documentId: doc.id,
      name: "Partner",
      email: "partner@example.com",
      signToken: randomUUID(),
      orderIndex: 0,
    },
    {
      documentId: doc.id,
      name: "Owner",
      email: "owner@example.com",
      signToken: randomUUID(),
      orderIndex: 1,
    },
  ]);
  return doc.id;
};

const scope = (key: string = randomUUID()) => ({
  integration: "mantle",
  organizationId: "org-1",
  key,
});

describe("idempotency keys", () => {
  test("accepts printable keys up to 255 characters", () => {
    expect(isValidIdempotencyKey("partner-onboarding:abc:123")).toBe(true);
    expect(isValidIdempotencyKey("")).toBe(false);
    expect(isValidIdempotencyKey("has space")).toBe(false);
    expect(isValidIdempotencyKey("x".repeat(256))).toBe(false);
  });

  test("a repeat after the first send returns its document", async () => {
    const s = scope();
    const first = await claimIdempotencyKey(db, s);
    expect(first.kind).toBe("new");
    if (first.kind !== "new") return;

    const documentId = await insertDocument("org-1");
    await bindIdempotencyKey(db, first.reservationId, documentId);

    expect(await claimIdempotencyKey(db, s)).toEqual({
      kind: "replay",
      documentId,
      status: "sent",
    });
    expect(await findIdempotentDocument(db, s)).toEqual({
      documentId,
      status: "sent",
    });
  });

  test("a repeat while the first is still running is told to wait", async () => {
    const s = scope();
    expect((await claimIdempotencyKey(db, s)).kind).toBe("new");
    expect(await claimIdempotencyKey(db, s)).toEqual({ kind: "in_progress" });
    expect(await findIdempotentDocument(db, s)).toBeNull();
  });

  test("a released key can be used again", async () => {
    const s = scope();
    const first = await claimIdempotencyKey(db, s);
    if (first.kind !== "new") throw new Error("expected a new claim");
    await releaseIdempotencyKey(db, first.reservationId);
    expect((await claimIdempotencyKey(db, s)).kind).toBe("new");
  });

  test("an abandoned reservation or an expired key is replaced", async () => {
    const abandoned = scope();
    await claimIdempotencyKey(db, abandoned);
    expect(
      (
        await claimIdempotencyKey(
          db,
          abandoned,
          new Date(Date.now() + IN_FLIGHT_MS + 1000),
        )
      ).kind,
    ).toBe("new");

    const expired = scope();
    const first = await claimIdempotencyKey(db, expired);
    if (first.kind !== "new") throw new Error("expected a new claim");
    await bindIdempotencyKey(
      db,
      first.reservationId,
      await insertDocument("org-1"),
    );
    expect(
      (
        await claimIdempotencyKey(
          db,
          expired,
          new Date(Date.now() + IDEMPOTENCY_WINDOW_MS + 1000),
        )
      ).kind,
    ).toBe("new");
  });

  test("keys are scoped to the integration and the workspace", async () => {
    const s = scope();
    const first = await claimIdempotencyKey(db, s);
    if (first.kind !== "new") throw new Error("expected a new claim");
    await bindIdempotencyKey(
      db,
      first.reservationId,
      await insertDocument("org-1"),
    );
    expect(
      (await claimIdempotencyKey(db, { ...s, integration: "other" })).kind,
    ).toBe("new");
    expect(
      (await claimIdempotencyKey(db, { ...s, organizationId: "org-2" })).kind,
    ).toBe("new");
  });

  test("deleting the document frees its key", async () => {
    const s = scope();
    const first = await claimIdempotencyKey(db, s);
    if (first.kind !== "new") throw new Error("expected a new claim");
    const documentId = await insertDocument("org-1");
    await bindIdempotencyKey(db, first.reservationId, documentId);
    await db.delete(document).where(eq(document.id, documentId));
    const [row] = await db
      .select()
      .from(idempotencyKey)
      .where(eq(idempotencyKey.key, s.key));
    expect(row).toBeUndefined();
  });
});

describe("integration status routes", () => {
  const app = () =>
    createIntegrationRoutes({
      getDb: () => db,
      integrations: parseIntegrationKeys(`mantle:${SECRET}`),
    });

  const get = (path: string, headers: Record<string, string> = {}) =>
    app().handle(
      new Request(`http://signet.test${path}`, {
        headers: {
          "x-signet-integration-key": SECRET,
          "x-signet-organization-id": "org-1",
          ...headers,
        },
      }),
    );

  test("answers a document's status and its signers' progress", async () => {
    const documentId = await insertDocument("org-1", "completed");
    const signedAt = new Date("2026-12-01T10:00:00Z");
    await db
      .update(signer)
      .set({ status: "signed", signedAt })
      .where(eq(signer.documentId, documentId));
    await db.insert(signatureEvent).values({
      documentId,
      index: 0,
      type: "document.completed",
      data: {},
      prevHash: "0",
      hash: "1",
      createdAt: new Date("2026-12-02T10:00:00Z"),
    });

    const res = await get(`/api/integrations/documents/${documentId}`);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toEqual({
      ok: true,
      documentId,
      status: "completed",
      completedAt: "2026-12-02T10:00:00.000Z",
      signers: [
        { orderIndex: 0, status: "signed", signedAt: signedAt.toISOString() },
        { orderIndex: 1, status: "signed", signedAt: signedAt.toISOString() },
      ],
    });
    // never a name or an email
    expect(JSON.stringify(body)).not.toContain("example.com");
  });

  test("never answers for another workspace's document", async () => {
    const documentId = await insertDocument("org-2");
    expect(
      (await get(`/api/integrations/documents/${documentId}`)).status,
    ).toBe(404);
    expect((await get("/api/integrations/documents/not-a-uuid")).status).toBe(
      404,
    );
  });

  test("refuses a bad key or a missing workspace", async () => {
    const documentId = await insertDocument("org-1");
    const path = `/api/integrations/documents/${documentId}`;
    expect(
      (await get(path, { "x-signet-integration-key": "x".repeat(48) })).status,
    ).toBe(401);
    expect((await get(path, { "x-signet-organization-id": "" })).status).toBe(
      400,
    );
  });

  test("finds the document an idempotent send created", async () => {
    const key = `partner-onboarding:${randomUUID()}`;
    const first = await claimIdempotencyKey(db, scope(key));
    if (first.kind !== "new") throw new Error("expected a new claim");
    const documentId = await insertDocument("org-1");
    await bindIdempotencyKey(db, first.reservationId, documentId);

    const res = await get(
      `/api/integrations/idempotency-keys/${encodeURIComponent(key)}`,
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, documentId, status: "sent" });

    expect(
      (
        await get(
          `/api/integrations/idempotency-keys/${encodeURIComponent(key)}`,
          { "x-signet-organization-id": "org-2" },
        )
      ).status,
    ).toBe(404);
  });
});

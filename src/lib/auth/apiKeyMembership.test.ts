import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from "bun:test";
import { eq } from "drizzle-orm";
import { createTestDb } from "../../test/testDb.ts";
import type { Db } from "../db/client.ts";
import {
  apiKey,
  document,
  field,
  signatureEvent,
  signer,
} from "../db/schema.ts";
import {
  createSigningRequest,
  deleteOwnedDocument,
} from "../documents/documentService.ts";
import {
  createApiKey,
  resolveApiKey,
  revokeMemberApiKeys,
  revokeUserApiKeys,
} from "./apiKeys.ts";
import {
  createWardenMembershipCheck,
  MembershipUnavailableError,
  membershipCheckFromEnv,
} from "./membership.ts";

// A key acts as its creator in one workspace, so it must stop working the
// moment the creator no longer belongs to that workspace, even when the
// removal event that revokes it was never delivered

const WORKSPACE = "org-team";
const CREATOR = "user-creator";
const TEAMMATE = "user-teammate";

/** Workspaces each person currently belongs to, as Warden would answer */
let memberships: Map<string, Set<string>>;
let checks: { userId: string; organizationId: string }[];

const isMember = async (userId: string, organizationId: string) => {
  checks.push({ userId, organizationId });
  return memberships.get(userId)?.has(organizationId) ?? false;
};

const unavailable = async (): Promise<boolean> => {
  throw new MembershipUnavailableError("warden down");
};

let db: Db;
let pdf: Uint8Array;

// One migrated database for the file (migrating is slow); each test starts
// from empty tables
beforeAll(async () => {
  db = await createTestDb();
  // a blank page keeps field detection quick
  const { PDFDocument } = await import("pdf-lib");
  const blank = await PDFDocument.create();
  blank.addPage([612, 792]);
  pdf = await blank.save();
});

beforeEach(async () => {
  await db.delete(signatureEvent);
  await db.delete(field);
  await db.delete(signer);
  await db.delete(document);
  await db.delete(apiKey);
  memberships = new Map([[CREATOR, new Set([WORKSPACE])]]);
  checks = [];
});

const issue = async (organizationId: string | undefined, sub = CREATOR) => {
  const created = await createApiKey(
    db,
    { sub, email: `${sub}@example.com`, organizationId },
    "CI",
  );
  if (!created.ok) throw new Error(created.error);
  return created.key;
};

describe("API key membership at use", () => {
  test("a key works while its creator is a member of the key's workspace", async () => {
    const key = await issue(WORKSPACE);

    const session = await resolveApiKey(db, key.secret, isMember);

    expect(session?.sub).toBe(CREATOR);
    expect(session?.workspaces).toEqual([{ id: WORKSPACE }]);
    expect(checks).toEqual([{ userId: CREATOR, organizationId: WORKSPACE }]);
  });

  test("a key stops working once its creator has left the workspace", async () => {
    const key = await issue(WORKSPACE);
    memberships.set(CREATOR, new Set());

    expect(await resolveApiKey(db, key.secret, isMember)).toBeNull();
  });

  test("a former member's key cannot delete a teammate's workspace document", async () => {
    const doc = await createSigningRequest(db, {
      name: "Teammate contract",
      pdf,
      signerName: "Ada Lovelace",
      ownerId: TEAMMATE,
      organizationId: WORKSPACE,
    });
    const key = await issue(WORKSPACE);
    memberships.set(CREATOR, new Set());

    const session = await resolveApiKey(db, key.secret, isMember);
    if (session) {
      await deleteOwnedDocument(
        db,
        doc.id,
        session.sub,
        (session.workspaces ?? []).map((w) => w.id),
      );
    }

    expect(session).toBeNull();
    expect(
      await db.select().from(document).where(eq(document.id, doc.id)),
    ).toHaveLength(1);
  });

  test("a refused use does not count as the key's last use", async () => {
    const key = await issue(WORKSPACE);
    memberships.set(CREATOR, new Set());
    await resolveApiKey(db, key.secret, isMember);

    const [row] = await db.select().from(apiKey).where(eq(apiKey.id, key.id));
    expect(row?.lastUsedAt).toBeNull();
  });

  test("a key with no workspace acts only as its owner and needs no membership", async () => {
    const key = await issue(undefined);

    const session = await resolveApiKey(db, key.secret, isMember);

    expect(session?.sub).toBe(CREATOR);
    expect(session?.workspaces).toBeUndefined();
    expect(checks).toEqual([]);
  });

  test("a membership check that cannot be answered fails closed", async () => {
    const key = await issue(WORKSPACE);

    await expect(resolveApiKey(db, key.secret, unavailable)).rejects.toThrow(
      MembershipUnavailableError,
    );
  });

  test("a revoked key is refused before membership is asked", async () => {
    const key = await issue(WORKSPACE);
    await revokeUserApiKeys(db, CREATOR);

    expect(await resolveApiKey(db, key.secret, isMember)).toBeNull();
    expect(checks).toEqual([]);
  });
});

describe("API key revocation", () => {
  test("revoking a removed member's keys leaves their other workspaces and teammates alone", async () => {
    const inTeam = await issue(WORKSPACE);
    const elsewhere = await issue("org-other");
    const teammate = await issue(WORKSPACE, TEAMMATE);

    expect(await revokeMemberApiKeys(db, WORKSPACE, CREATOR)).toBe(1);

    const live = await db.select().from(apiKey);
    const revoked = new Map(live.map((r) => [r.id, r.revokedAt !== null]));
    expect(revoked.get(inTeam.id)).toBe(true);
    expect(revoked.get(elsewhere.id)).toBe(false);
    expect(revoked.get(teammate.id)).toBe(false);
  });

  test("revoking a deleted account's keys covers every workspace and personal keys", async () => {
    const inTeam = await issue(WORKSPACE);
    const personal = await issue(undefined);
    const teammate = await issue(WORKSPACE, TEAMMATE);

    expect(await revokeUserApiKeys(db, CREATOR)).toBe(2);
    // already revoked keys are not counted again
    expect(await revokeUserApiKeys(db, CREATOR)).toBe(0);

    const live = await db.select().from(apiKey);
    const revoked = new Map(live.map((r) => [r.id, r.revokedAt !== null]));
    expect(revoked.get(inTeam.id)).toBe(true);
    expect(revoked.get(personal.id)).toBe(true);
    expect(revoked.get(teammate.id)).toBe(false);
  });
});

describe("Warden membership check", () => {
  let server: ReturnType<typeof Bun.serve>;
  let requests: { body: unknown; serviceKey: string | null }[];
  let answer: { status: number; allowed: boolean };

  beforeAll(() => {
    server = Bun.serve({
      port: 0,
      fetch: async (req) => {
        requests.push({
          body: await req.json(),
          serviceKey: req.headers.get("x-service-key"),
        });
        return Response.json(
          { allowed: answer.allowed },
          { status: answer.status },
        );
      },
    });
  });

  afterAll(() => {
    server.stop(true);
  });

  beforeEach(() => {
    requests = [];
    answer = { status: 200, allowed: true };
  });

  const check = () =>
    createWardenMembershipCheck({
      apiUrl: `http://localhost:${server.port}`,
      serviceKey: "authz-key",
    });

  test("asks whether the person holds any role in the workspace, as a service", async () => {
    expect(await check()("user-1", "org-1")).toBe(true);

    expect(requests).toHaveLength(1);
    expect(requests[0]?.serviceKey).toBe("authz-key");
    expect(requests[0]?.body).toMatchObject({
      user: "user:user-1",
      relation: "member",
      object: "organization:org-1",
    });
  });

  test("a person with no role in the workspace is not a member", async () => {
    answer = { status: 200, allowed: false };
    expect(await check()("user-2", "org-1")).toBe(false);
  });

  test("an error from Warden is unavailable, not a denial or a grant", async () => {
    answer = { status: 500, allowed: true };
    await expect(check()("user-3", "org-1")).rejects.toThrow(
      MembershipUnavailableError,
    );
  });
});

describe("membership check from the environment", () => {
  test("without Warden in production every check is unavailable", async () => {
    const check = membershipCheckFromEnv({ NODE_ENV: "production" });
    await expect(check("user-1", "org-1")).rejects.toThrow(
      MembershipUnavailableError,
    );
  });

  test("without Warden in development membership is assumed", async () => {
    const check = membershipCheckFromEnv({ NODE_ENV: "development" });
    expect(await check("user-1", "org-1")).toBe(true);
  });
});

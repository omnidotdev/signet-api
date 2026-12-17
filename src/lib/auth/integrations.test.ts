import { describe, expect, test } from "bun:test";
import {
  matchIntegration,
  parseIntegrationKeys,
  resolveIntegration,
} from "./integrations.ts";

const SECRET = "m".repeat(48);
const integrations = parseIntegrationKeys(`mantle:${SECRET}`);

const headers = (over: Record<string, string> = {}) => ({
  "x-signet-integration-key": SECRET,
  "x-signet-owner-id": "user-1",
  "x-signet-owner-email": "owner@example.com",
  "x-signet-owner-name": encodeURIComponent("Ada Lovelace"),
  "x-signet-organization-id": "org-1",
  ...over,
});

describe("product integrations", () => {
  test("parses name:secret entries and drops short or malformed ones", () => {
    expect(
      parseIntegrationKeys(`mantle:${SECRET}, short:abc, nope, :${SECRET}`),
    ).toEqual([{ name: "mantle", secret: SECRET }]);
    expect(parseIntegrationKeys(undefined)).toEqual([]);
  });

  test("matches only the exact secret", () => {
    expect(matchIntegration(integrations, SECRET)?.name).toBe("mantle");
    expect(matchIntegration(integrations, `${SECRET}x`)).toBeNull();
    expect(matchIntegration(integrations, "")).toBeNull();
  });

  test("acts for a workspace member, marked as an integration", async () => {
    const result = await resolveIntegration(
      integrations,
      headers(),
      async (user, org) => user === "user-1" && org === "org-1",
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.session).toMatchObject({
      sub: "user-1",
      email: "owner@example.com",
      name: "Ada Lovelace",
      organizationId: "org-1",
      integration: "mantle",
    });
    expect(result.session.apiKeyId).toBeUndefined();
  });

  test("refuses a person outside the workspace", async () => {
    const result = await resolveIntegration(
      integrations,
      headers(),
      async () => false,
    );
    expect(result).toEqual({ ok: false, error: "not_a_member" });
  });

  test("refuses a wrong key or a request without a workspace", async () => {
    const member = async () => true;
    expect(
      await resolveIntegration(
        integrations,
        headers({ "x-signet-integration-key": "x".repeat(48) }),
        member,
      ),
    ).toEqual({ ok: false, error: "invalid_integration_key" });
    expect(
      await resolveIntegration(
        integrations,
        headers({ "x-signet-organization-id": "" }),
        member,
      ),
    ).toEqual({ ok: false, error: "invalid_integration_key" });
  });
});

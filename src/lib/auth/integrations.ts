/**
 * First-party product integrations: another Omni product (Mantle, say) calling
 * Signet on behalf of the person using it, so they never paste an API key.
 *
 * Each product has its own secret in `SIGNET_INTEGRATION_KEYS` (a comma list
 * of `name:secret`, declared in IaC). A request presents its secret in
 * `x-signet-integration-key` along with the person (`x-signet-owner-id`, their
 * Gatekeeper user id, plus email and display name) and the workspace
 * (`x-signet-organization-id`). The person must currently be a member of that
 * workspace, asked of Warden on every request, so a product can never act for
 * someone outside it. An integration acts like that person in that workspace,
 * except that it can never reveal a sensitive value or download a sealed
 * document holding one
 */

import { timingSafeEqual } from "node:crypto";
import type { MembershipCheck } from "./membership.ts";
import type { Session } from "./session.ts";

export interface Integration {
  name: string;
  secret: string;
}

/** Parse `name:secret` entries; entries without both parts are dropped */
export const parseIntegrationKeys = (raw: string | undefined): Integration[] =>
  (raw ?? "")
    .split(",")
    .map((entry) => entry.trim())
    .flatMap((entry) => {
      const sep = entry.indexOf(":");
      const name = entry.slice(0, sep).trim();
      const secret = entry.slice(sep + 1).trim();
      return sep > 0 && name && secret.length >= 32 ? [{ name, secret }] : [];
    });

/** The integration a presented secret belongs to, compared in constant time */
export const matchIntegration = (
  integrations: Integration[],
  presented: string,
): Integration | null => {
  const given = Buffer.from(presented);
  for (const integration of integrations) {
    const expected = Buffer.from(integration.secret);
    if (expected.length === given.length && timingSafeEqual(expected, given))
      return integration;
  }
  return null;
};

export type IntegrationAuth =
  | { ok: true; session: Session }
  | { ok: false; error: "invalid_integration_key" | "not_a_member" };

/** The display name sent URL-encoded in a header */
const decodeName = (raw: string | undefined): string | undefined => {
  if (!raw) return undefined;
  try {
    return decodeURIComponent(raw).trim().slice(0, 200) || undefined;
  } catch {
    return undefined;
  }
};

/**
 * Resolve an integration request to a session for the person it acts for.
 * Throws MembershipUnavailableError when Warden cannot answer
 */
export const resolveIntegration = async (
  integrations: Integration[],
  headers: Record<string, string | undefined>,
  isMember: MembershipCheck,
): Promise<IntegrationAuth> => {
  const integration = matchIntegration(
    integrations,
    headers["x-signet-integration-key"] ?? "",
  );
  const ownerId = headers["x-signet-owner-id"]?.trim();
  const organizationId = headers["x-signet-organization-id"]?.trim();
  if (!integration || !ownerId || !organizationId)
    return { ok: false, error: "invalid_integration_key" };
  if (!(await isMember(ownerId, organizationId)))
    return { ok: false, error: "not_a_member" };
  return {
    ok: true,
    session: {
      sub: ownerId,
      email: headers["x-signet-owner-email"]?.trim() ?? "",
      name: decodeName(headers["x-signet-owner-name"]),
      organizationId,
      workspaces: [{ id: organizationId }],
      integration: integration.name,
    },
  };
};

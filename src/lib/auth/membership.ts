/**
 * Workspace membership, asked of Warden (Omni's authorization service, which
 * mirrors Gatekeeper's workspace roles). A managed API key acts as its creator
 * in one workspace, so every use asks whether the creator still holds a role
 * there: a key never outlives the access of the person who issued it.
 *
 * Signet gives every workspace role (owner, admin, member) the same document
 * rights, so the check is Warden's `member` relation, which each of those
 * roles satisfies and which a person removed from the workspace no longer has
 */

import { createAuthzProvider } from "@omnidotdev/providers/authz";

/** Whether a person currently holds a role in a workspace */
export type MembershipCheck = (
  userId: string,
  organizationId: string,
) => Promise<boolean>;

/**
 * Membership could not be answered (Warden unreachable, erroring, or not
 * configured in production). Callers refuse the request rather than guess
 */
export class MembershipUnavailableError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = "MembershipUnavailableError";
  }
}

/** Ask Warden, as a service, whether a person is a member of a workspace */
export const createWardenMembershipCheck = ({
  apiUrl,
  serviceKey,
}: {
  apiUrl: string;
  serviceKey?: string;
}): MembershipCheck => {
  const authz = createAuthzProvider({ apiUrl, serviceKey });
  return async (userId, organizationId) => {
    try {
      return await authz.checkPermission(
        userId,
        "organization",
        organizationId,
        "member",
      );
    } catch (err) {
      throw new MembershipUnavailableError(
        "workspace membership check failed",
        {
          cause: err,
        },
      );
    }
  };
};

/**
 * The membership check for this deployment. With `AUTHZ_API_URL` set it asks
 * Warden. Without it, production fails closed (every check is unavailable, so
 * workspace keys are refused) while development and tests assume membership
 */
export const membershipCheckFromEnv = (
  env: Record<string, string | undefined> = process.env,
): MembershipCheck => {
  if (env.AUTHZ_API_URL) {
    return createWardenMembershipCheck({
      apiUrl: env.AUTHZ_API_URL,
      serviceKey: env.AUTHZ_SERVICE_KEY,
    });
  }
  if (env.NODE_ENV === "production") {
    return async () => {
      throw new MembershipUnavailableError("AUTHZ_API_URL not set");
    };
  }
  return async () => true;
};

import { Elysia } from "elysia";
import type { Db } from "../db/client.ts";
import { logSafeError } from "../logging/logSafeError.ts";
import { jsonStream } from "./jsonStream.ts";
import { checkExportAuth, isEntityUuid } from "./serviceAuth.ts";
import { buildSignetExport } from "./signetExport.ts";

export interface AccountExportRoutesDeps {
  /** Database handle, resolved per request so the module loads without one */
  getDb: () => Db;
  /** `ACCOUNT_EXPORT_SERVICE_KEY`, read on every request */
  serviceKey?: () => string | undefined;
}

/** A plausible single email address, or null */
const parseEmail = (value: string | null): string | null => {
  const address = value?.trim();

  return address &&
    address.length <= 320 &&
    /^[^\s@,<>]+@[^\s@,<>]+$/.test(address)
    ? address
    : null;
};

/**
 * Signet's part of a person's "Download your data" archive.
 * `GET /account-export/:userId?personalWorkspaceId=<uuid>`
 *
 * Called only by Gatekeeper, which builds the archive in the background and
 * has already authenticated the person. Authenticated with
 * `Authorization: Bearer <ACCOUNT_EXPORT_SERVICE_KEY>`, a key only Gatekeeper
 * holds: no session, API key, or other credential is accepted (a person
 * cannot call this for themself, let alone for anyone else), and with the key
 * unset every call is refused. Mounted ahead of the session and API key
 * resolution, so the service key is never looked up as an API key.
 *
 * Answers `{ product, exportedAt, user, documentsSentToYou, workspace,
 * notIncluded }` as JSON
 * streamed while it is read (no Content-Length), so an export of any size
 * never sits in memory whole. Carries no signing link, access code, token,
 * key, or PDF bytes
 */
export const createAccountExportRoutes = ({
  getDb,
  serviceKey = () => process.env.ACCOUNT_EXPORT_SERVICE_KEY,
}: AccountExportRoutesDeps) =>
  new Elysia({ name: "account-export-routes" }).get(
    "/account-export/:userId",
    async ({ params, query, request, set }) => {
      set.headers["cache-control"] = "no-store";

      const auth = checkExportAuth(
        request.headers.get("authorization"),
        serviceKey(),
      );

      if (auth === "unconfigured") {
        console.error(
          "[signet] account export refused: ACCOUNT_EXPORT_SERVICE_KEY is not set",
        );
        set.status = 503;
        return { error: "Account export is unavailable" };
      }

      if (auth !== "ok") {
        set.status = 401;
        return { error: "Unauthorized" };
      }

      const { userId } = params;
      const personalWorkspaceId: unknown = query.personalWorkspaceId;

      if (
        !isEntityUuid(userId) ||
        (personalWorkspaceId !== undefined &&
          !isEntityUuid(personalWorkspaceId))
      ) {
        set.status = 400;
        return { error: "Invalid user or workspace id" };
      }

      let document: Awaited<ReturnType<typeof buildSignetExport>>;

      try {
        document = await buildSignetExport({
          db: getDb(),
          userId,
          personalWorkspaceId,
          // Gatekeeper sends the address only once it is verified, in a
          // header so it never lands in a URL or an access log
          verifiedEmail: parseEmail(request.headers.get("x-account-email")),
        });
      } catch (error) {
        console.error("[signet] account export failed:", logSafeError(error));
        set.status = 500;
        return { error: "Signet data is unavailable, try again later" };
      }

      return new Response(
        jsonStream(document, (error) =>
          console.error(
            "[signet] account export failed while streaming:",
            logSafeError(error),
          ),
        ),
        {
          headers: {
            "content-type": "application/json; charset=utf-8",
            "cache-control": "no-store",
          },
        },
      );
    },
  );

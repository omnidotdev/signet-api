/**
 * Read-only status for product integrations (Mantle, say), so a product that
 * missed one of Signet's events can catch up on its own schedule, with no
 * person to act for. Authenticated by the integration's own key and scoped to
 * the workspace it names; answers only what Signet's events already carry
 * (a document's status and when its signers signed), never a name, email,
 * field value, or file. Mounted ahead of the session resolution, which would
 * otherwise demand a person for an integration key
 */

import { and, asc, eq } from "drizzle-orm";
import { Elysia } from "elysia";
import type { Integration } from "../auth/integrations.ts";
import { matchIntegration } from "../auth/integrations.ts";
import type { Db } from "../db/client.ts";
import { document, signatureEvent, signer } from "../db/schema.ts";
import {
  findIdempotentDocument,
  isValidIdempotencyKey,
} from "./idempotency.ts";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** A document's progress, as an integration may read it */
export interface IntegrationDocumentStatus {
  documentId: string;
  /** draft | sent | completed | voided | expired */
  status: string;
  /** when every signer had signed and the document was sealed */
  completedAt: string | null;
  /** each signer's progress, in signing order */
  signers: { orderIndex: number; status: string; signedAt: string | null }[];
}

/** A document's status in a workspace, or null when it holds no such document */
export const integrationDocumentStatus = async (
  db: Db,
  documentId: string,
  organizationId: string,
): Promise<IntegrationDocumentStatus | null> => {
  if (!UUID.test(documentId)) return null;
  const [doc] = await db
    .select({ id: document.id, status: document.status })
    .from(document)
    .where(
      and(
        eq(document.id, documentId),
        eq(document.organizationId, organizationId),
      ),
    );
  if (!doc) return null;

  const signers = await db
    .select({
      orderIndex: signer.orderIndex,
      status: signer.status,
      signedAt: signer.signedAt,
    })
    .from(signer)
    .where(eq(signer.documentId, doc.id))
    .orderBy(asc(signer.orderIndex));

  const [completed] = await db
    .select({ createdAt: signatureEvent.createdAt })
    .from(signatureEvent)
    .where(
      and(
        eq(signatureEvent.documentId, doc.id),
        eq(signatureEvent.type, "document.completed"),
      ),
    )
    .limit(1);

  return {
    documentId: doc.id,
    status: doc.status,
    completedAt: completed?.createdAt.toISOString() ?? null,
    signers: signers.map((s) => ({
      orderIndex: s.orderIndex,
      status: s.status,
      signedAt: s.signedAt?.toISOString() ?? null,
    })),
  };
};

export interface IntegrationRoutesDeps {
  /** Database handle, resolved per request so the module loads without one */
  getDb: () => Db;
  integrations: Integration[];
  /** Takes one request from an integration's budget; false when spent */
  take?: (integration: string) => boolean;
}

/**
 * `GET /api/integrations/documents/:id`: a document's status in the
 * workspace named by `x-signet-organization-id`.
 * `GET /api/integrations/idempotency-keys/:key`: the document an idempotent
 * send by this integration created in that workspace, with its status.
 *
 * A missing or unknown integration key is a 401, a missing workspace a 400,
 * and a document or key the workspace does not hold a 404
 */
export const createIntegrationRoutes = ({
  getDb,
  integrations,
  take = () => true,
}: IntegrationRoutesDeps) => {
  const authorize = (
    headers: Record<string, string | undefined>,
    set: { status?: number | string; headers: Record<string, unknown> },
  ):
    | { ok: true; integration: string; organizationId: string }
    | { ok: false; body: { ok: false; error: string } } => {
    set.headers["cache-control"] = "no-store";
    const integration = matchIntegration(
      integrations,
      headers["x-signet-integration-key"] ?? "",
    );
    if (!integration) {
      set.status = 401;
      return {
        ok: false,
        body: { ok: false, error: "invalid_integration_key" },
      };
    }
    const organizationId = headers["x-signet-organization-id"]?.trim();
    if (!organizationId) {
      set.status = 400;
      return { ok: false, body: { ok: false, error: "missing_organization" } };
    }
    if (!take(integration.name)) {
      set.status = 429;
      set.headers["retry-after"] = "60";
      return { ok: false, body: { ok: false, error: "rate_limited" } };
    }
    return { ok: true, integration: integration.name, organizationId };
  };

  return new Elysia({ name: "integration-routes" })
    .get(
      "/api/integrations/documents/:id",
      async ({ params, headers, set }) => {
        const auth = authorize(headers, set);
        if (!auth.ok) return auth.body;
        const status = await integrationDocumentStatus(
          getDb(),
          params.id,
          auth.organizationId,
        );
        if (!status) {
          set.status = 404;
          return { ok: false, error: "not_found" };
        }
        return { ok: true, ...status };
      },
    )
    .get(
      "/api/integrations/idempotency-keys/:key",
      async ({ params, headers, set }) => {
        const auth = authorize(headers, set);
        if (!auth.ok) return auth.body;
        const key = params.key;
        const found = isValidIdempotencyKey(key)
          ? await findIdempotentDocument(getDb(), {
              integration: auth.integration,
              organizationId: auth.organizationId,
              key,
            })
          : null;
        if (!found) {
          set.status = 404;
          return { ok: false, error: "not_found" };
        }
        return { ok: true, ...found };
      },
    );
};

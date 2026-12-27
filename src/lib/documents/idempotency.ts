/**
 * Idempotent template sends for product integrations. An integration sends an
 * `idempotency-key` header with a send; a repeat of that key from the same
 * integration in the same workspace within a day returns the document the
 * first request created (without emailing anyone again) instead of creating a
 * second. That makes a retry after a timeout safe, when the first request may
 * have finished after the caller gave up on it.
 *
 * The key is reserved before the document is created, so a repeat that
 * arrives while the first is still running is told to wait rather than
 * racing it. A reservation whose send failed is released; one left behind by
 * a crash is treated as abandoned after a few minutes
 */

import { and, eq, isNull } from "drizzle-orm";
import type { Db } from "../db/client.ts";
import { document, idempotencyKey } from "../db/schema.ts";

/** How long a key keeps returning the document its first request created */
export const IDEMPOTENCY_WINDOW_MS = 24 * 60 * 60 * 1000;

/** A reservation still without its document after this long was abandoned */
export const IN_FLIGHT_MS = 5 * 60 * 1000;

const MAX_KEY_LENGTH = 255;

/** Whether a presented key is usable: 1 to 255 printable ASCII characters */
export const isValidIdempotencyKey = (key: string): boolean =>
  key.length > 0 && key.length <= MAX_KEY_LENGTH && /^[\x21-\x7e]+$/.test(key);

/** Who a key belongs to: the integration and the workspace it sent for */
export interface IdempotencyScope {
  integration: string;
  organizationId: string;
  key: string;
}

export type IdempotencyClaim =
  /** the key is reserved for this request; bind or release it when done */
  | { kind: "new"; reservationId: string }
  /** an earlier request with this key created this document */
  | { kind: "replay"; documentId: string; status: string }
  /** an earlier request with this key is still running */
  | { kind: "in_progress" };

const scopeMatches = (scope: IdempotencyScope) =>
  and(
    eq(idempotencyKey.integration, scope.integration),
    eq(idempotencyKey.organizationId, scope.organizationId),
    eq(idempotencyKey.key, scope.key),
  );

/**
 * What an existing row means for a new request with its key: a replay of its
 * document, a send still in flight, or null when it expired or was abandoned
 * and may be replaced
 */
const existingClaim = (
  row: { documentId: string | null; status: string | null; createdAt: Date },
  now: Date,
): IdempotencyClaim | null => {
  const age = now.getTime() - row.createdAt.getTime();
  if (row.documentId)
    return age < IDEMPOTENCY_WINDOW_MS
      ? {
          kind: "replay",
          documentId: row.documentId,
          status: row.status ?? "sent",
        }
      : null;
  return age < IN_FLIGHT_MS ? { kind: "in_progress" } : null;
};

/**
 * Reserve a key for a send, or learn that an earlier request with it created
 * a document or is still running
 */
export const claimIdempotencyKey = async (
  db: Db,
  scope: IdempotencyScope,
  now: Date = new Date(),
): Promise<IdempotencyClaim> => {
  for (let attempt = 0; attempt < 3; attempt++) {
    const [row] = await db
      .select({
        id: idempotencyKey.id,
        documentId: idempotencyKey.documentId,
        status: document.status,
        createdAt: idempotencyKey.createdAt,
      })
      .from(idempotencyKey)
      .leftJoin(document, eq(document.id, idempotencyKey.documentId))
      .where(scopeMatches(scope));

    if (row) {
      const claim = existingClaim(row, now);
      if (claim) return claim;
      // expired or abandoned: free the key for this request
      await db.delete(idempotencyKey).where(eq(idempotencyKey.id, row.id));
    }

    const [inserted] = await db
      .insert(idempotencyKey)
      .values({ ...scope, createdAt: now })
      .onConflictDoNothing()
      .returning({ id: idempotencyKey.id });
    if (inserted) return { kind: "new", reservationId: inserted.id };
    // another request reserved it first; read what it holds
  }
  return { kind: "in_progress" };
};

/** Record the document a reserved key's send created */
export const bindIdempotencyKey = async (
  db: Db,
  reservationId: string,
  documentId: string,
): Promise<void> => {
  await db
    .update(idempotencyKey)
    .set({ documentId })
    .where(eq(idempotencyKey.id, reservationId));
};

/** Free a reserved key whose send created nothing, so it can be retried */
export const releaseIdempotencyKey = async (
  db: Db,
  reservationId: string,
): Promise<void> => {
  await db
    .delete(idempotencyKey)
    .where(
      and(
        eq(idempotencyKey.id, reservationId),
        isNull(idempotencyKey.documentId),
      ),
    );
};

/**
 * The document a key's send created in the workspace, for an integration that
 * gave up waiting for the answer, with its status; null when none did
 */
export const findIdempotentDocument = async (
  db: Db,
  scope: IdempotencyScope,
): Promise<{ documentId: string; status: string } | null> => {
  const [row] = await db
    .select({ documentId: document.id, status: document.status })
    .from(idempotencyKey)
    .innerJoin(document, eq(document.id, idempotencyKey.documentId))
    .where(
      and(
        scopeMatches(scope),
        eq(document.organizationId, scope.organizationId),
      ),
    );
  return row ?? null;
};

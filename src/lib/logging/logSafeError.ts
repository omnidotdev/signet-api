import { DrizzleQueryError } from "drizzle-orm";

/**
 * What a failure may log: its name and message, except a failed query's,
 * whose message carries the query's parameters (signing tokens, signer names
 * and emails, field values), so its underlying driver error is named instead
 */
export const logSafeError = (error: unknown): string => {
  if (!(error instanceof Error)) return "unknown error";

  if (error instanceof DrizzleQueryError) {
    return error.cause instanceof Error
      ? `failed query: ${error.cause.message}`
      : "failed query";
  }

  return `${error.name}: ${error.message}`;
};

/**
 * A failure's stack trace for triage, or the stack of a failed query's
 * underlying driver error, never the query error's own (its first line is the
 * message carrying the parameters)
 */
export const logSafeStack = (error: unknown): string | undefined => {
  if (error instanceof DrizzleQueryError) {
    return error.cause instanceof Error ? error.cause.stack : undefined;
  }

  return error instanceof Error ? error.stack : undefined;
};

import { describe, expect, it } from "bun:test";
import { DrizzleQueryError } from "drizzle-orm";

import { logSafeError, logSafeStack } from "./logSafeError.ts";

const SIGN_TOKEN = "secret-sign-token";

const failedQuery = (cause: Error) =>
  new DrizzleQueryError(
    'select * from "signer" where "sign_token" = $1',
    [SIGN_TOKEN],
    cause,
  );

describe("logSafeError", () => {
  it("never logs a failed query's parameters", () => {
    const logged = logSafeError(failedQuery(new Error("deadlock detected")));

    expect(logged).toBe("failed query: deadlock detected");
    expect(logged).not.toContain(SIGN_TOKEN);
  });

  it("names any other error by its message", () => {
    expect(logSafeError(new TypeError("boom"))).toBe("TypeError: boom");
    expect(logSafeError("thrown string")).toBe("unknown error");
  });
});

describe("logSafeStack", () => {
  it("never logs a failed query's own stack, only its driver error's", () => {
    const cause = new Error("deadlock detected");
    const stack = logSafeStack(failedQuery(cause));

    expect(stack).toBe(cause.stack);
    expect(stack ?? "").not.toContain(SIGN_TOKEN);
  });

  it("keeps any other error's stack", () => {
    const error = new TypeError("boom");

    expect(logSafeStack(error)).toBe(error.stack);
    expect(logSafeStack("thrown string")).toBeUndefined();
  });
});

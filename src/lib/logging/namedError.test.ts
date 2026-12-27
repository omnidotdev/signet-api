import { expect, test } from "bun:test";

import describeError from "./describeError.ts";
import namedError from "./namedError.ts";

test("a known failure is told apart in a log by its name and status", () => {
  const error = namedError("LookupFailed", "lookup of a@example.com: 503", 503);

  expect(error.message).toBe("lookup of a@example.com: 503");
  expect(describeError(error)).toBe("LookupFailed (statusCode=503)");
  expect(describeError(namedError("LookupEmpty", "no rows"))).toBe(
    "LookupEmpty",
  );
});

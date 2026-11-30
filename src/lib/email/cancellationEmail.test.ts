import { describe, expect, it } from "bun:test";

import { renderCancellation } from "./cancellationEmail.ts";

const base = {
  to: "ada@example.com",
  signerName: "Ada",
  documentName: "Lease",
  reason: "withdrawn" as const,
};

describe("cancellation email", () => {
  it("points a signer at replying when the sender's address is known", () => {
    const html = renderCancellation({
      ...base,
      sender: { name: "Olive Owner", email: "olive@example.com" },
    });
    expect(html).toContain("reply to this email to reach Olive Owner");
    expect(html).not.toContain("contact the sender");
  });

  it("keeps the plain line when no sender address is known", () => {
    const html = renderCancellation({
      ...base,
      sender: { name: "Olive Owner", email: null },
    });
    expect(html).toContain("contact the sender");
    expect(html).not.toContain("reply to this email");
  });

  it("escapes the sender's name", () => {
    const html = renderCancellation({
      ...base,
      sender: { name: "<b>Olive</b>", email: "olive@example.com" },
    });
    expect(html).toContain("&lt;b&gt;Olive&lt;/b&gt;");
  });
});

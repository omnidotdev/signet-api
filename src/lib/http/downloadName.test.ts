import { describe, expect, it } from "bun:test";

import { contentDisposition, pdfFileName } from "./downloadName";

describe("pdfFileName", () => {
  it("names the file after the document in kebab case", () => {
    expect(pdfFileName("MatterForge partner onboarding")).toBe(
      "matterforge-partner-onboarding.pdf",
    );
    expect(pdfFileName("TopCrush OA", "certificate")).toBe(
      "topcrush-oa-certificate.pdf",
    );
  });

  it("does not double the extension of an uploaded file name", () => {
    expect(pdfFileName("lease.PDF")).toBe("lease.pdf");
    expect(pdfFileName("Offer Letter.docx")).toBe("offer-letter.pdf");
  });

  it("drops characters a file system rejects and collapses separators", () => {
    expect(pdfFileName('a/b: "c"')).toBe("a-b-c.pdf");
    expect(pdfFileName("  Q4 -- NDA (v2)  ")).toBe("q4-nda-v2.pdf");
    expect(pdfFileName("  ")).toBe("document.pdf");
    expect(pdfFileName("***")).toBe("document.pdf");
  });

  it("folds accents and keeps other scripts", () => {
    expect(pdfFileName("Café Contrat")).toBe("cafe-contrat.pdf");
    expect(pdfFileName("契約書")).toBe("契約書.pdf");
  });
});

describe("contentDisposition", () => {
  it("keeps a plain name readable and quotes it safely", () => {
    expect(contentDisposition("attachment", "TopCrush OA.pdf")).toBe(
      "attachment; filename=\"TopCrush OA.pdf\"; filename*=UTF-8''TopCrush%20OA.pdf",
    );
  });

  it("carries non-ASCII names in UTF-8 with an ASCII fallback", () => {
    expect(contentDisposition("inline", "Café.pdf")).toBe(
      "inline; filename=\"Caf_.pdf\"; filename*=UTF-8''Caf%C3%A9.pdf",
    );
  });
});

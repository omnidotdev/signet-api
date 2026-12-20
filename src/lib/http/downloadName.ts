/**
 * A PDF file name from a document's title, in lowercase kebab case
 * ("MatterForge partner onboarding" becomes matterforge-partner-onboarding.pdf),
 * so a download is named after the document with no spaces, no doubled ".pdf"
 * and nothing a file system rejects. Accents fold to plain letters and other
 * scripts are kept. An optional suffix tells related files apart
 */
export const pdfFileName = (title: string, suffix?: string): string => {
  const kebab = (s: string) =>
    s
      .normalize("NFKD")
      .replace(/\p{M}/gu, "")
      .toLowerCase()
      .replace(/[^\p{L}\p{N}]+/gu, "-")
      .replace(/^-+|-+$/g, "");
  const base =
    kebab(title.replace(/\.(pdf|docx|png|jpe?g)$/i, "")) || "document";
  return `${[base, suffix && kebab(suffix)].filter(Boolean).join("-")}.pdf`;
};

/**
 * A Content-Disposition header carrying the file name both as a plain ASCII
 * fallback and as UTF-8 (RFC 6266), so names with accents or emoji survive
 */
export const contentDisposition = (
  disposition: "attachment" | "inline",
  filename: string,
): string => {
  const ascii = filename.replace(/[^\x20-\x7e]|["\\]/g, "_");
  const utf8 = encodeURIComponent(filename).replace(
    /['()*]/g,
    (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`,
  );
  return `${disposition}; filename="${ascii}"; filename*=UTF-8''${utf8}`;
};

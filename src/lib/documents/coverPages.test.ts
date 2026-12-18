import { afterEach, beforeAll, describe, expect, spyOn, test } from "bun:test";
import { PDFDocument, PDFPage, StandardFonts } from "pdf-lib";
import type { CoverFonts, Run } from "./coverPages.ts";
import {
  inlineRuns,
  parseCoverText,
  renderCoverPages,
  runsWidth,
  wrapRuns,
} from "./coverPages.ts";

let fonts: CoverFonts;

beforeAll(async () => {
  const doc = await PDFDocument.create();
  fonts = {
    regular: await doc.embedFont(StandardFonts.Helvetica),
    bold: await doc.embedFont(StandardFonts.HelveticaBold),
    italic: await doc.embedFont(StandardFonts.HelveticaOblique),
    boldItalic: await doc.embedFont(StandardFonts.HelveticaBoldOblique),
  };
});

const textOf = (runs: Run[]) => runs.map((run) => run.text).join("");

describe("inline emphasis", () => {
  test("reads bold, italic, code, and links into runs", () => {
    expect(
      inlineRuns(
        "**Your code:** `AUDREY` gives *your* audience __10% off__ at [the shop](https://example.com).",
      ),
    ).toEqual([
      { text: "Your code:", style: "bold" },
      { text: " AUDREY gives ", style: "regular" },
      { text: "your", style: "italic" },
      { text: " audience ", style: "regular" },
      { text: "10% off", style: "bold" },
      { text: " at the shop (https://example.com).", style: "regular" },
    ]);
  });

  test("reads underscore italics and bold italics", () => {
    expect(inlineRuns("an _italic_ and ***both*** word")).toEqual([
      { text: "an ", style: "regular" },
      { text: "italic", style: "italic" },
      { text: " and ", style: "regular" },
      { text: "both", style: "boldItalic" },
      { text: " word", style: "regular" },
    ]);
  });

  test("keeps blanks, snake_case, lone stars, and escapes as text", () => {
    for (const text of [
      "Name: ____________________  Date: __________",
      "a snake_case_name here",
      "5 * 3 * 2",
      "an \\*escaped\\* star",
      "an **unclosed bold",
    ]) {
      const runs = inlineRuns(text);
      expect(runs.every((run) => run.style === "regular")).toBe(true);
    }
    expect(textOf(inlineRuns("an \\*escaped\\* star"))).toBe(
      "an *escaped* star",
    );
    expect(textOf(inlineRuns("Name: ____  Date: ____"))).toBe(
      "Name: ____ Date: ____",
    );
  });

  test("reads emphasis across a wrapped list item", () => {
    const [item] = parseCoverText("- Paid by **Zelle\n  monthly** to you");
    expect(item?.kind === "item" && item.runs).toEqual([
      { text: "Paid by ", style: "regular" },
      { text: "Zelle monthly", style: "bold" },
      { text: " to you", style: "regular" },
    ]);
  });
});

describe("wrapping mixed faces", () => {
  test("wraps a line of bold and regular text, measuring each in its own face", () => {
    const runs = inlineRuns(
      "**Your commission:** 10% of the item total (after the discount, not counting shipping or tax) on every order that uses your **code**, for as long as this agreement runs.",
    );
    const width = 220;
    const lines = wrapRuns(fonts, runs, 10.5, width);

    expect(lines.length).toBeGreaterThan(1);
    for (const line of lines)
      expect(runsWidth(fonts, line, 10.5)).toBeLessThanOrEqual(width);
    expect(lines.map(textOf).join(" ")).toBe(textOf(runs));
    expect(lines[0]?.[0]).toEqual({
      text: "Your commission:",
      style: "bold",
    });
    expect(lines[0]?.some((run) => run.style === "regular")).toBe(true);
    const codeLine = lines.find((line) =>
      line.some((run) => run.style === "bold" && run.text === "code"),
    );
    expect(codeLine).toBeDefined();
  });

  test("gives a bold word the room its own face takes", () => {
    const word = "mmmmmmmmmm";
    const regularWidth = fonts.regular.widthOfTextAtSize(word, 12);
    const boldWidth = fonts.bold.widthOfTextAtSize(word, 12);
    expect(boldWidth).toBeGreaterThan(regularWidth);
    // two words fit side by side in the regular face but not in bold
    const width = regularWidth * 2 + fonts.regular.widthOfTextAtSize(" ", 12);
    expect(
      wrapRuns(
        fonts,
        [{ text: `${word} ${word}`, style: "regular" }],
        12,
        width,
      ),
    ).toHaveLength(1);
    expect(
      wrapRuns(fonts, [{ text: `${word} ${word}`, style: "bold" }], 12, width),
    ).toHaveLength(2);
  });

  test("breaks a word wider than the line", () => {
    const lines = wrapRuns(
      fonts,
      [{ text: "x".repeat(200), style: "bold" }],
      10.5,
      100,
    );
    expect(lines.length).toBeGreaterThan(1);
    for (const line of lines)
      expect(runsWidth(fonts, line, 10.5)).toBeLessThanOrEqual(100);
    expect(lines.map(textOf).join("")).toBe("x".repeat(200));
  });
});

describe("drawing the cover", () => {
  afterEach(() => {
    spyOn(PDFPage.prototype, "drawText").mockRestore();
  });

  test("draws emphasis in its face with no markdown marks left", async () => {
    const drawn: { text: string; font: string }[] = [];
    const original = PDFPage.prototype.drawText;
    spyOn(PDFPage.prototype, "drawText").mockImplementation(function (
      this: PDFPage,
      text,
      options,
    ) {
      drawn.push({ text, font: options?.font?.name ?? "" });
      return original.call(this, text, options);
    });

    await renderCoverPages(
      "Partner Agreement",
      [
        'This agreement is between **MatterForge LLC** and **Ada** ("you").',
        "",
        "- **Your code:** `ADA` gives your audience **10% off**, *always*.",
        "- See [the shop](https://example.com).",
      ].join("\n"),
    );

    const all = drawn.map((d) => d.text).join("\n");
    expect(all).not.toContain("**");
    expect(all).not.toContain("`");
    expect(all).not.toContain("](");
    expect(drawn).toContainEqual({
      text: "MatterForge LLC",
      font: "Helvetica-Bold",
    });
    expect(drawn).toContainEqual({
      text: "always",
      font: "Helvetica-Oblique",
    });
    expect(drawn.some((d) => d.text.includes("ADA gives"))).toBe(true);
  });

  test("keeps the signature and date fields where they were", async () => {
    const cover = await renderCoverPages("Agreement", "Short **terms**.");
    expect(
      cover.fields.map(({ type, x, y, width, height }) => ({
        type,
        x,
        y,
        width,
        height,
      })),
    ).toEqual([
      {
        type: "signature",
        x: 72,
        y: expect.any(Number),
        width: 260,
        height: 24,
      },
      { type: "date", x: 372, y: expect.any(Number), width: 168, height: 16 },
    ]);
  });

  test("stacks a signature label's lines under the signature line", async () => {
    const drawn: { text: string; y: number }[] = [];
    const original = PDFPage.prototype.drawText;
    spyOn(PDFPage.prototype, "drawText").mockImplementation(function (
      this: PDFPage,
      text,
      options,
    ) {
      drawn.push({ text, y: options?.y ?? 0 });
      return original.call(this, text, options);
    });

    await renderCoverPages("Agreement", "Short terms.", [
      { label: "Ada Partner", role: 0 },
      { label: "Bea Owner\nOwner\nAcme LLC", role: 1 },
    ]);

    const line = (text: string) => drawn.find((d) => d.text === text);
    expect(line("Bea Owner")).toBeDefined();
    expect(line("Owner")).toBeDefined();
    expect(line("Acme LLC")).toBeDefined();
    expect(line("Bea Owner")!.y).toBeGreaterThan(line("Owner")!.y);
    expect(line("Owner")!.y).toBeGreaterThan(line("Acme LLC")!.y);
    // "Signature:" and "Date:" sit in front of their lines, never under them
    const captions = drawn.filter((d) => d.text === "Signature:");
    expect(captions).toHaveLength(2);
    expect(drawn.filter((d) => d.text === "Date:")).toHaveLength(2);
    expect(captions[1]!.y).toBeGreaterThan(line("Bea Owner")!.y + 11);
    expect(drawn.some((d) => d.text === "Signature" || d.text === "Date")).toBe(
      false,
    );
  });
});

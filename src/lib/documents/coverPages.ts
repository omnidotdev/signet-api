/**
 * Cover pages: a short text document (an agreement, a letter) laid out into
 * Letter pages and placed before a template, so one signing request can carry
 * both, for example a partner agreement followed by a W-9.
 *
 * The text is a small markdown subset: `#`, `##`, `###` headings, paragraphs,
 * `-`/`*` bullets, `1.` numbered items, and inline emphasis, links, and code
 * (shown as plain text). The last page ends with a signature line and a date
 * line for the first signer, returned as fields, and optionally a second pair
 * for a party who countersigns
 */

import type { PDFFont, PDFPage } from "pdf-lib";
import { PDFDocument, rgb, StandardFonts } from "pdf-lib";
import type { TemplateField } from "../db/schema.ts";

export const COVER_TITLE_MAX = 200;
export const COVER_TEXT_MAX = 100_000;

const PAGE_W = 612;
const PAGE_H = 792;
const MARGIN = 72;
const CONTENT_W = PAGE_W - MARGIN * 2;
const BODY_SIZE = 10.5;
const LINE_GAP = 1.4;
const INK = rgb(0.1, 0.1, 0.12);
const MUTED = rgb(0.35, 0.35, 0.4);
/** Height one signature block needs at the end of the text */
const SIGNATURE_BLOCK_H = 96;
/** Longest label a signature line can carry */
export const SIGNATURE_LABEL_MAX = 200;

/** One signature and date line at the end of the cover, for a signer's role */
export interface SignatureBlock {
  /** shown under the signature line, e.g. "Acme LLC, by Bea Owner" */
  label: string;
  /** the signer role (index in signing order) whose fields these are */
  role: number;
}

const DEFAULT_BLOCKS: SignatureBlock[] = [{ label: "Signature", role: 0 }];

type Block =
  | { kind: "heading"; level: 1 | 2 | 3; text: string }
  | { kind: "paragraph"; text: string }
  | { kind: "item"; marker: string; text: string };

/** Inline markdown to plain text: emphasis, code, and links lose their marks */
const plainInline = (raw: string): string =>
  raw
    .replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, "$1 ($2)")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/(\*\*|__)(.+?)\1/g, "$2")
    .replace(/(^|[^\w*])[*_]([^*_\n]+)[*_](?=[^\w*]|$)/g, "$1$2")
    .replace(/\s+/g, " ")
    .trim();

/** Parse the markdown subset into blocks, joining wrapped lines */
export const parseCoverText = (text: string): Block[] => {
  const blocks: Block[] = [];
  let paragraph: string[] = [];
  const flush = () => {
    if (paragraph.length > 0) {
      const joined = plainInline(paragraph.join(" "));
      if (joined) blocks.push({ kind: "paragraph", text: joined });
      paragraph = [];
    }
  };
  for (const rawLine of text.replace(/\r\n?/g, "\n").split("\n")) {
    const line = rawLine.trim();
    if (!line) {
      flush();
      continue;
    }
    const heading = /^(#{1,6})\s+(.*)$/.exec(line);
    if (heading) {
      flush();
      const level = Math.min(heading[1]?.length ?? 1, 3) as 1 | 2 | 3;
      blocks.push({
        kind: "heading",
        level,
        text: plainInline(heading[2] ?? ""),
      });
      continue;
    }
    const bullet = /^[-*+]\s+(.*)$/.exec(line);
    const numbered = /^(\d+)[.)]\s+(.*)$/.exec(line);
    if (bullet || numbered) {
      flush();
      blocks.push({
        kind: "item",
        marker: numbered ? `${numbered[1]}.` : "•",
        text: plainInline((numbered ? numbered[2] : bullet?.[1]) ?? ""),
      });
      continue;
    }
    // a continuation of the previous list item, else part of a paragraph
    const last = blocks.at(-1);
    if (
      paragraph.length === 0 &&
      last?.kind === "item" &&
      /^\s{2,}/.test(rawLine)
    ) {
      last.text = plainInline(`${last.text} ${line}`);
      continue;
    }
    paragraph.push(line);
  }
  flush();
  return blocks;
};

/**
 * Keep only characters the standard Helvetica face can draw, replacing any
 * other with a close ASCII stand-in or `?`, so an unusual character never
 * fails the whole document
 */
const drawable = (font: PDFFont, text: string): string => {
  const supported = new Set(font.getCharacterSet());
  return [...text.normalize("NFC")]
    .map((ch) => {
      const cp = ch.codePointAt(0) as number;
      if (supported.has(cp)) return ch;
      const ascii = ch.normalize("NFD").replace(/[\u0300-\u036f]/g, "");
      return ascii && supported.has(ascii.codePointAt(0) as number)
        ? ascii
        : "?";
    })
    .join("");
};

/** Greedy word wrap to a width at a size */
const wrap = (
  font: PDFFont,
  text: string,
  size: number,
  width: number,
): string[] => {
  const lines: string[] = [];
  let line = "";
  for (const word of text.split(" ")) {
    const candidate = line ? `${line} ${word}` : word;
    if (font.widthOfTextAtSize(candidate, size) <= width) {
      line = candidate;
      continue;
    }
    if (line) lines.push(line);
    // a single word wider than the line is broken by characters
    let rest = word;
    while (font.widthOfTextAtSize(rest, size) > width) {
      let cut = rest.length - 1;
      while (
        cut > 1 &&
        font.widthOfTextAtSize(rest.slice(0, cut), size) > width
      )
        cut -= 1;
      lines.push(rest.slice(0, cut));
      rest = rest.slice(cut);
    }
    line = rest;
  }
  if (line) lines.push(line);
  return lines;
};

export interface CoverPages {
  /** the rendered cover pages */
  pdf: Uint8Array;
  pageCount: number;
  /** the signature and date fields for each signature block, on the last page */
  fields: TemplateField[];
}

/**
 * Lay out a titled text document into pages ending with signature blocks, one
 * per block given (by default a single "Signature" line for the first signer)
 */
export const renderCoverPages = async (
  title: string,
  text: string,
  blocks: SignatureBlock[] = DEFAULT_BLOCKS,
): Promise<CoverPages> => {
  const doc = await PDFDocument.create();
  const regular = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);

  let page: PDFPage = doc.addPage([PAGE_W, PAGE_H]);
  let y = PAGE_H - MARGIN;
  const newPage = () => {
    page = doc.addPage([PAGE_W, PAGE_H]);
    y = PAGE_H - MARGIN;
  };
  const writeLines = (
    lines: string[],
    font: PDFFont,
    size: number,
    x: number,
    color = INK,
  ) => {
    const lh = size * LINE_GAP;
    for (const line of lines) {
      if (y - lh < MARGIN) newPage();
      y -= lh;
      page.drawText(line, { x, y, size, font, color });
    }
  };

  const heading = drawable(bold, title.trim());
  writeLines(wrap(bold, heading, 18, CONTENT_W), bold, 18, MARGIN);
  y -= 12;

  for (const block of parseCoverText(text)) {
    if (block.kind === "heading") {
      const size = block.level === 1 ? 15 : block.level === 2 ? 13 : 11.5;
      // keep a heading with at least two lines of what follows
      if (y - size * LINE_GAP - BODY_SIZE * LINE_GAP * 2 < MARGIN) newPage();
      y -= 8;
      writeLines(
        wrap(bold, drawable(bold, block.text), size, CONTENT_W),
        bold,
        size,
        MARGIN,
      );
      y -= 2;
      continue;
    }
    if (block.kind === "item") {
      const indent = 16;
      const lines = wrap(
        regular,
        drawable(regular, block.text),
        BODY_SIZE,
        CONTENT_W - indent,
      );
      const lh = BODY_SIZE * LINE_GAP;
      if (y - lh < MARGIN) newPage();
      page.drawText(drawable(regular, block.marker), {
        x: MARGIN + 2,
        y: y - lh,
        size: BODY_SIZE,
        font: regular,
        color: INK,
      });
      writeLines(lines, regular, BODY_SIZE, MARGIN + indent);
      y -= 3;
      continue;
    }
    writeLines(
      wrap(regular, drawable(regular, block.text), BODY_SIZE, CONTENT_W),
      regular,
      BODY_SIZE,
      MARGIN,
    );
    y -= 7;
  }

  // the signature blocks: a signature line and a date line each, labeled
  // beneath, kept together on the last page
  if (y - SIGNATURE_BLOCK_H * blocks.length < MARGIN) newPage();
  const sigW = 260;
  const dateX = MARGIN + sigW + 40;
  const dateW = CONTENT_W - sigW - 40;
  const fields: TemplateField[] = [];
  const pageNumber = doc.getPageCount();
  blocks.forEach((block, i) => {
    const lineY = y - 60 - i * SIGNATURE_BLOCK_H;
    // a long label wraps onto a second line, which still clears the next block
    const label = wrap(
      regular,
      drawable(regular, block.label.trim() || "Signature"),
      9,
      sigW,
    ).slice(0, 2);
    for (const [x, w, lines] of [
      [MARGIN, sigW, label],
      [dateX, dateW, ["Date"]],
    ] as const) {
      page.drawLine({
        start: { x, y: lineY },
        end: { x: x + w, y: lineY },
        thickness: 0.75,
        color: MUTED,
      });
      lines.forEach((line, n) => {
        page.drawText(line, {
          x,
          y: lineY - 13 - n * 11,
          size: 9,
          font: regular,
          color: MUTED,
        });
      });
    }
    fields.push(
      {
        type: "signature",
        page: pageNumber,
        x: MARGIN,
        y: lineY + 2,
        width: sigW,
        height: 24,
        role: block.role,
        required: true,
      },
      {
        type: "date",
        page: pageNumber,
        x: dateX,
        y: lineY + 2,
        width: dateW,
        height: 16,
        role: block.role,
        required: true,
        dateFormat: "us",
      },
    );
  });

  return {
    pdf: await doc.save(),
    pageCount: doc.getPageCount(),
    fields,
  };
};

/**
 * One PDF of the cover pages followed by the template's pages, with the
 * template's fields moved down by the cover's page count
 */
export const prependCover = async (
  cover: CoverPages,
  templatePdf: Uint8Array,
  templateFields: TemplateField[],
): Promise<{ pdf: Uint8Array; fields: TemplateField[] }> => {
  const out = await PDFDocument.create();
  const coverDoc = await PDFDocument.load(cover.pdf);
  const templateDoc = await PDFDocument.load(templatePdf);
  for (const p of await out.copyPages(coverDoc, coverDoc.getPageIndices()))
    out.addPage(p);
  for (const p of await out.copyPages(
    templateDoc,
    templateDoc.getPageIndices(),
  ))
    out.addPage(p);
  return {
    pdf: await out.save(),
    fields: [
      ...cover.fields,
      ...templateFields.map((f) => ({ ...f, page: f.page + cover.pageCount })),
    ],
  };
};

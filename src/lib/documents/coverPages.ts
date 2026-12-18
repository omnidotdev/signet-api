/**
 * Cover pages: a short text document (an agreement, a letter) laid out into
 * Letter pages and placed before a template, so one signing request can carry
 * both, for example a partner agreement followed by a W-9.
 *
 * The text is a small markdown subset: `#`, `##`, `###` headings, paragraphs,
 * `-`/`*` bullets, `1.` numbered items, and inline `**bold**`, `*italic*`,
 * links (shown as "label (url)"), and code (shown without its backticks). The
 * last page ends with a signature line and a date line for the first signer,
 * returned as fields, and optionally a second pair for a party who countersigns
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
  /**
   * shown under the signature line, one line per line of the label, e.g.
   * "Bea Owner\nOwner\nAcme LLC"
   */
  label: string;
  /** the signer role (index in signing order) whose fields these are */
  role: number;
}

const DEFAULT_BLOCKS: SignatureBlock[] = [{ label: "Signature", role: 0 }];

/** The face a piece of text is drawn in */
export type RunStyle = "regular" | "bold" | "italic" | "boldItalic";

/** A piece of text drawn in one face */
export interface Run {
  text: string;
  style: RunStyle;
}

/** The fonts each style draws with */
export type CoverFonts = Record<RunStyle, PDFFont>;

type Block =
  | { kind: "heading"; level: 1 | 2 | 3; text: string }
  | { kind: "paragraph"; text: string; runs: Run[] }
  | { kind: "item"; marker: string; text: string; runs: Run[] };

const styleOf = (bold: boolean, italic: boolean): RunStyle =>
  bold ? (italic ? "boldItalic" : "bold") : italic ? "italic" : "regular";

const isSpace = (ch: string | undefined) => ch === undefined || /\s/.test(ch);
const isWordChar = (ch: string | undefined) =>
  ch !== undefined && /[\p{L}\p{N}]/u.test(ch);

/** The length of the run of `ch` starting at `at` */
const runLength = (src: string, at: number, ch: string) => {
  let end = at;
  while (src[end] === ch) end += 1;
  return end - at;
};

/**
 * Where an emphasis delimiter of `n` copies of `ch` opened at `from` closes,
 * or -1. A closer has the same length, follows a non-space, and an underscore
 * closer is not followed by a letter (so snake_case stays text)
 */
const findCloser = (src: string, from: number, ch: string, n: number) => {
  let at = from;
  while (at < src.length) {
    if (src[at] === "\\") {
      at += 2;
      continue;
    }
    if (src[at] === "`") {
      const close = src.indexOf("`", at + 1);
      if (close !== -1) {
        at = close + 1;
        continue;
      }
    }
    if (src[at] !== ch) {
      at += 1;
      continue;
    }
    const m = runLength(src, at, ch);
    if (
      m === n &&
      !isSpace(src[at - 1]) &&
      (ch !== "_" || !isWordChar(src[at + m]))
    )
      return at;
    at += m;
  }
  return -1;
};

/** Add text to the runs, joining it to the last run when the face matches */
const pushRun = (runs: Run[], text: string, style: RunStyle) => {
  if (!text) return;
  const last = runs.at(-1);
  if (last?.style === style) last.text += text;
  else runs.push({ text, style });
};

/** ASCII punctuation, which a backslash makes literal */
const ESCAPABLE = /[!-/:-@[-`{-~]/;

const LINK = /^\[([^\]]+)\]\(([^)\s]+)\)/;

/**
 * Inline markdown to styled runs: `**bold**`/`__bold__`, `*italic*`/`_italic_`,
 * `***both***`, links as "label (url)", code without its backticks, and `\`
 * escapes. A delimiter that never closes, or a longer run such as a `____`
 * blank, stays as text
 */
const parseRuns = (
  src: string,
  bold = false,
  italic = false,
  runs: Run[] = [],
): Run[] => {
  const style = styleOf(bold, italic);
  let text = "";
  const flushText = () => {
    pushRun(runs, text, style);
    text = "";
  };
  let i = 0;
  while (i < src.length) {
    const ch = src[i] as string;
    if (
      ch === "\\" &&
      i + 1 < src.length &&
      ESCAPABLE.test(src[i + 1] as string)
    ) {
      text += src[i + 1];
      i += 2;
      continue;
    }
    if (ch === "`") {
      const close = src.indexOf("`", i + 1);
      if (close > i + 1) {
        text += src.slice(i + 1, close);
        i = close + 1;
        continue;
      }
    }
    if (ch === "[") {
      const link = LINK.exec(src.slice(i));
      if (link) {
        const [whole, label = "", url = ""] = link;
        flushText();
        parseRuns(label, bold, italic, runs);
        if (label.trim() !== url) pushRun(runs, ` (${url})`, style);
        i += whole.length;
        continue;
      }
    }
    if (ch === "*" || ch === "_") {
      const n = runLength(src, i, ch);
      const opens =
        n <= 3 &&
        !isSpace(src[i + n]) &&
        (ch !== "_" || !isWordChar(src[i - 1]));
      const close = opens ? findCloser(src, i + n, ch, n) : -1;
      if (close > i + n) {
        flushText();
        parseRuns(
          src.slice(i + n, close),
          bold || n >= 2,
          italic || n !== 2,
          runs,
        );
        i = close + n;
        continue;
      }
      text += src.slice(i, i + n);
      i += n;
      continue;
    }
    text += ch;
    i += 1;
  }
  flushText();
  return runs;
};

/** Inline markdown to styled runs, with whitespace collapsed */
export const inlineRuns = (raw: string): Run[] => {
  const runs = parseRuns(raw.replace(/\s+/g, " ").trim());
  const first = runs[0];
  const last = runs.at(-1);
  if (first) first.text = first.text.trimStart();
  if (last) last.text = last.text.trimEnd();
  return runs.filter((run) => run.text);
};

/** Inline markdown to plain text: emphasis, code, and links lose their marks */
const plainInline = (raw: string): string =>
  inlineRuns(raw)
    .map((run) => run.text)
    .join("");

/** Parse the markdown subset into blocks, joining wrapped lines */
export const parseCoverText = (text: string): Block[] => {
  const blocks: Block[] = [];
  let paragraph: string[] = [];
  // the markdown of the last list item, so a wrapped line joins it before
  // its emphasis is read
  let itemRaw = "";
  const flush = () => {
    if (paragraph.length > 0) {
      const runs = inlineRuns(paragraph.join(" "));
      const joined = runs.map((run) => run.text).join("");
      if (joined) blocks.push({ kind: "paragraph", text: joined, runs });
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
      const raw = (numbered ? numbered[2] : bullet?.[1]) ?? "";
      itemRaw = raw;
      blocks.push({
        kind: "item",
        marker: numbered ? `${numbered[1]}.` : "•",
        text: plainInline(raw),
        runs: inlineRuns(raw),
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
      itemRaw = `${itemRaw} ${line}`;
      last.text = plainInline(itemRaw);
      last.runs = inlineRuns(itemRaw);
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

/** Each run made drawable in its own face */
const drawableRuns = (fonts: CoverFonts, runs: Run[]): Run[] =>
  runs.map((run) => ({ ...run, text: drawable(fonts[run.style], run.text) }));

/** The width of a line of runs, each measured in its own face */
export const runsWidth = (fonts: CoverFonts, runs: Run[], size: number) =>
  runs.reduce(
    (sum, run) => sum + fonts[run.style].widthOfTextAtSize(run.text, size),
    0,
  );

/** Break a word too wide for a line into pieces that fit, keeping faces */
const breakWord = (
  fonts: CoverFonts,
  word: Run[],
  size: number,
  width: number,
): Run[][] => {
  const pieces: Run[][] = [];
  let piece: Run[] = [];
  for (const run of word) {
    for (const ch of run.text) {
      const candidate: Run[] = [];
      for (const r of piece) pushRun(candidate, r.text, r.style);
      pushRun(candidate, ch, run.style);
      if (piece.length > 0 && runsWidth(fonts, candidate, size) > width) {
        pieces.push(piece);
        piece = [];
        pushRun(piece, ch, run.style);
      } else piece = candidate;
    }
  }
  if (piece.length > 0) pieces.push(piece);
  return pieces;
};

/**
 * Greedy word wrap of styled runs to a width at a size, measuring each piece
 * in its own face, so a bold word takes the room it is drawn in
 */
export const wrapRuns = (
  fonts: CoverFonts,
  runs: Run[],
  size: number,
  width: number,
): Run[][] => {
  // words are the text between spaces, which may change face mid-word (a
  // bold name followed by a regular comma), and each keeps the space before it
  const words: { space: Run | null; parts: Run[] }[] = [];
  let parts: Run[] = [];
  let space: Run | null = null;
  const endWord = () => {
    if (parts.length > 0) words.push({ space, parts });
    parts = [];
  };
  for (const run of runs) {
    run.text.split(/( )/).forEach((piece) => {
      if (piece === " ") {
        endWord();
        space = { text: " ", style: run.style };
      } else if (piece) pushRun(parts, piece, run.style);
    });
  }
  endWord();

  const lines: Run[][] = [];
  let line: Run[] = [];
  let lineWidth = 0;
  for (const word of words) {
    const wordWidth = runsWidth(fonts, word.parts, size);
    const gap =
      line.length > 0 && word.space ? runsWidth(fonts, [word.space], size) : 0;
    if (line.length > 0 && lineWidth + gap + wordWidth <= width) {
      if (word.space) pushRun(line, " ", word.space.style);
      for (const part of word.parts) pushRun(line, part.text, part.style);
      lineWidth += gap + wordWidth;
      continue;
    }
    if (line.length > 0) lines.push(line);
    line = [];
    lineWidth = 0;
    const pieces =
      wordWidth > width
        ? breakWord(fonts, word.parts, size, width)
        : [word.parts];
    const lastPiece = pieces.pop() ?? [];
    lines.push(...pieces);
    for (const part of lastPiece) pushRun(line, part.text, part.style);
    lineWidth = runsWidth(fonts, line, size);
  }
  if (line.length > 0) lines.push(line);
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
  const fonts: CoverFonts = {
    regular,
    bold,
    italic: await doc.embedFont(StandardFonts.HelveticaOblique),
    boldItalic: await doc.embedFont(StandardFonts.HelveticaBoldOblique),
  };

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

  const writeRunLines = (lines: Run[][], size: number, x: number) => {
    const lh = size * LINE_GAP;
    for (const line of lines) {
      if (y - lh < MARGIN) newPage();
      y -= lh;
      let at = x;
      for (const run of line) {
        const font = fonts[run.style];
        page.drawText(run.text, { x: at, y, size, font, color: INK });
        at += font.widthOfTextAtSize(run.text, size);
      }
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
      const lines = wrapRuns(
        fonts,
        drawableRuns(fonts, block.runs),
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
      writeRunLines(lines, BODY_SIZE, MARGIN + indent);
      y -= 3;
      continue;
    }
    writeRunLines(
      wrapRuns(fonts, drawableRuns(fonts, block.runs), BODY_SIZE, CONTENT_W),
      BODY_SIZE,
      MARGIN,
    );
    y -= 7;
  }

  // the signature blocks: "Signature:" and "Date:" each label the line they
  // sit in front of, the signer's name, title and company stack under the
  // signature line, all kept together on the last page
  if (y - SIGNATURE_BLOCK_H * blocks.length < MARGIN) newPage();
  const sigW = 260;
  const dateX = MARGIN + sigW + 40;
  const dateW = CONTENT_W - sigW - 40;
  const fields: TemplateField[] = [];
  const pageNumber = doc.getPageCount();
  blocks.forEach((block, i) => {
    const lineY = y - 60 - i * SIGNATURE_BLOCK_H;
    // each line of the label stacks under the signature line, a long line
    // wrapping; four lines still clear the next block
    const named = block.label
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean)
      .filter((line, n) => n > 0 || !/^signature$/i.test(line))
      .flatMap((line) => wrap(regular, drawable(regular, line), 9, sigW))
      .slice(0, 4);
    // the lines and fields keep their place (sent documents rely on it), so
    // each label hangs just in front of its line: "Signature:" in the left
    // margin, "Date:" in the gap between the two lines
    for (const [x, w, caption] of [
      [MARGIN, sigW, "Signature:"],
      [dateX, dateW, "Date:"],
    ] as const) {
      page.drawText(caption, {
        x: x - regular.widthOfTextAtSize(caption, 9) - 4,
        y: lineY + 2,
        size: 9,
        font: regular,
        color: MUTED,
      });
      page.drawLine({
        start: { x, y: lineY },
        end: { x: x + w, y: lineY },
        thickness: 0.75,
        color: MUTED,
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
    named.forEach((line, n) => {
      page.drawText(line, {
        x: MARGIN,
        y: lineY - 13 - n * 11,
        size: 9,
        font: regular,
        color: MUTED,
      });
    });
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

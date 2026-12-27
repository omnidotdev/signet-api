/**
 * Built-in templates every account can start from, shipped with Signet rather
 * than saved by a person. Each pairs a public form with its field layout.
 *
 * The W-9 is the official IRS Form W-9 (see assets/templates/README.md). Its
 * own fillable form fields are removed when it loads, and Signet's fields are
 * placed over the same boxes (positions read from the form's own field
 * rectangles, in PDF points from the bottom-left of page 1)
 */

import { PDFDict, PDFDocument, PDFName } from "pdf-lib";
import type { TemplateField } from "../db/schema.ts";

export interface BuiltinTemplate {
  id: string;
  name: string;
  /** signer role labels in signing order */
  roles: string[];
  fields: TemplateField[];
  /** the template's PDF bytes */
  pdf: () => Promise<Uint8Array>;
}

/** The W-9 has one signer role: the payee */
const W9_ROLE = 0;

const text = (
  x: number,
  y: number,
  width: number,
  height: number,
  extra: Partial<TemplateField> = {},
): TemplateField => ({
  type: "text",
  page: 1,
  x,
  y,
  width,
  height,
  role: W9_ROLE,
  required: false,
  ...extra,
});

/** One of the line 3a tax classification boxes: exactly one is ticked */
const classification = (x: number, y: number): TemplateField => ({
  type: "checkbox",
  page: 1,
  x,
  y,
  width: 8,
  height: 8,
  role: W9_ROLE,
  required: true,
  groupId: "w9-3a",
});

const W9_FIELDS: TemplateField[] = [
  // line 1: name (as shown on the payee's income tax return)
  text(58.6, 660, 517.4, 14, { required: true }),
  // line 2: business name or disregarded entity name, if different
  text(58.6, 636, 517.4, 14),
  // line 3a: individual, C corp, S corp, partnership, trust/estate, LLC, other
  classification(73, 603.7),
  classification(180, 603.7),
  classification(252, 603.7),
  classification(324, 603.7),
  classification(388.8, 603.7),
  classification(73, 590.5),
  classification(73, 554),
  // line 3a: the LLC's tax classification (C, S, or P)
  text(417.6, 589, 28.8, 11),
  // line 3a: "Other" classification, described
  text(162.4, 552, 284, 12),
  // line 3b: foreign partners, owners, or beneficiaries
  {
    type: "checkbox",
    page: 1,
    x: 440.6,
    y: 521,
    width: 8,
    height: 8,
    role: W9_ROLE,
    required: false,
  },
  // line 4: exempt payee code and FATCA exemption code
  text(543.6, 588, 32.4, 12),
  text(500.6, 552, 75.4, 12),
  // lines 5 and 6: address, then city, state, and ZIP code
  text(58.6, 492, 329.4, 14, { required: true }),
  text(58.6, 468, 329.4, 14, { required: true }),
  // Part I: the taxpayer identification number, an SSN or an EIN (one of)
  text(417.6, 396, 158.4, 24, {
    required: true,
    groupId: "w9-tin",
    sensitive: true,
    format: "ssn",
  }),
  text(417.6, 348, 144, 24, {
    required: true,
    groupId: "w9-tin",
    sensitive: true,
    format: "ein",
  }),
  // Part II: signature of U.S. person, and the date
  {
    type: "signature",
    page: 1,
    x: 122,
    y: 192,
    width: 255,
    height: 22,
    role: W9_ROLE,
    required: true,
  },
  {
    type: "date",
    page: 1,
    x: 405,
    y: 192,
    width: 150,
    height: 14,
    role: W9_ROLE,
    required: true,
    dateFormat: "us",
  },
];

const W9_PATH = new URL("../../../assets/templates/fw9.pdf", import.meta.url);

let w9Bytes: Promise<Uint8Array> | null = null;

/**
 * The official form without its fillable fields: they would sit on top of the
 * marks Signet stamps and invite a reader to fill the wrong layer
 */
const loadW9 = async (): Promise<Uint8Array> => {
  const doc = await PDFDocument.load(await Bun.file(W9_PATH).arrayBuffer());
  // drop every form widget from the pages, then the form itself
  for (const page of doc.getPages()) {
    const annots = page.node.Annots();
    if (!annots) continue;
    const kept = annots
      .asArray()
      .filter(
        (ref) =>
          doc.context.lookup(ref, PDFDict).get(PDFName.of("Subtype")) !==
          PDFName.of("Widget"),
      );
    if (kept.length === 0) page.node.delete(PDFName.of("Annots"));
    else page.node.set(PDFName.of("Annots"), doc.context.obj(kept));
  }
  doc.catalog.delete(PDFName.of("AcroForm"));
  return doc.save();
};

export const BUILTIN_TEMPLATES: BuiltinTemplate[] = [
  {
    id: "w9",
    name: "W-9 (Request for Taxpayer Identification Number)",
    roles: ["Payee"],
    fields: W9_FIELDS,
    pdf: () => {
      w9Bytes ??= loadW9().catch((err) => {
        w9Bytes = null;
        throw err;
      });
      return w9Bytes;
    },
  },
];

/** A built-in template by id, or null */
export const builtinTemplate = (id: string): BuiltinTemplate | null =>
  BUILTIN_TEMPLATES.find((t) => t.id === id) ?? null;

/**
 * Sensitive text fields: formats, validation, and masking.
 *
 * A sensitive field holds a value such as a taxpayer identification number. Its
 * value is validated against the field's format (when it has one), sealed with
 * the field cipher, and only ever shown masked: everything but the last four
 * digits is hidden. The same rules run in the signing page, so a signer sees a
 * bad number before submitting
 */

/** Formats a sensitive field can require */
export const SENSITIVE_FORMATS = ["ssn", "ein"] as const;
export type SensitiveFormat = (typeof SENSITIVE_FORMATS)[number];

/** The format of a field, or null for an unknown or absent one */
export const sensitiveFormatOrNull = (
  raw: string | null | undefined,
): SensitiveFormat | null =>
  SENSITIVE_FORMATS.includes(raw as SensitiveFormat)
    ? (raw as SensitiveFormat)
    : null;

/**
 * Normalize a value to its format's dashed form: SSN `###-##-####`, EIN
 * `##-#######`. Input may carry dashes or spaces. Null when it does not fit.
 * An SSN whose area, group, or serial is all zeros is never issued, and an
 * area of 666 or 9xx is not an SSN, so those are refused too
 */
export const normalizeSensitive = (
  format: SensitiveFormat,
  raw: string,
): string | null => {
  const compact = raw.replace(/[\s-]/g, "");
  if (!/^\d{9}$/.test(compact)) return null;
  if (format === "ssn") {
    const area = compact.slice(0, 3);
    const group = compact.slice(3, 5);
    const serial = compact.slice(5);
    if (area === "000" || area === "666" || area.startsWith("9")) return null;
    if (group === "00" || serial === "0000") return null;
    return `${area}-${group}-${serial}`;
  }
  if (compact.startsWith("00")) return null;
  return `${compact.slice(0, 2)}-${compact.slice(2)}`;
};

/**
 * The masked form of a value: every digit but the last four replaced with `*`,
 * keeping the format's dashes so the shape stays recognizable
 * (`***-**-6789`, `**-***6789`). A value with four digits or fewer is fully
 * masked so a short secret is never shown whole
 */
export const maskSensitive = (value: string): string => {
  const digits = value.replace(/[^0-9A-Za-z]/g, "").length;
  const visible = digits > 4 ? 4 : 0;
  let seen = 0;
  return value
    .split("")
    .map((ch) => {
      if (!/[0-9A-Za-z]/.test(ch)) return ch;
      seen += 1;
      return seen > digits - visible ? ch : "*";
    })
    .join("");
};

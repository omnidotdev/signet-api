/**
 * Application-level encryption for sensitive field values (a tax ID such as an
 * SSN or EIN). Values are sealed with AES-256-GCM before they reach the
 * database, so a database dump or backup never holds them in the clear.
 *
 * Keys come from `SIGNET_FIELD_KEYS`, a comma list of `version:base64key`
 * entries (each key 32 random bytes). New values are always sealed with the
 * highest version; older versions stay listed only so existing values can be
 * read, which is how a key is rotated without rewriting old rows. Each
 * ciphertext is bound to its field id (as GCM associated data), so a sealed
 * value copied onto another field fails to open.
 *
 * With no key configured the cipher is unavailable and every encrypt throws:
 * sensitive fields are refused rather than ever stored in the clear.
 */

import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

const ALGORITHM = "aes-256-gcm";
const NONCE_BYTES = 12;
const TAG_BYTES = 16;
const KEY_BYTES = 32;

/** A sealed value as stored on a field row */
export interface SealedValue {
  /** base64 of nonce, ciphertext and auth tag, in that order */
  ciphertext: string;
  /** the key version that sealed it */
  keyVersion: number;
}

/** Thrown when a sensitive value must be sealed or opened but no key is set */
export class FieldCipherUnavailableError extends Error {
  readonly code = "sensitive_fields_unavailable";
  constructor() {
    super("sensitive field encryption key not configured");
    this.name = "FieldCipherUnavailableError";
  }
}

export interface FieldCipher {
  /** whether a key is configured, so sensitive fields can be used */
  available: boolean;
  encrypt(plaintext: string, fieldId: string): SealedValue;
  decrypt(sealed: SealedValue, fieldId: string): string;
}

/**
 * Parse `version:base64key` entries. Throws on a malformed entry or a key that
 * is not exactly 32 bytes, so a bad secret fails loudly at boot
 */
export const parseFieldKeys = (raw: string): Map<number, Buffer> => {
  const keys = new Map<number, Buffer>();
  for (const entry of raw
    .split(",")
    .map((e) => e.trim())
    .filter(Boolean)) {
    const sep = entry.indexOf(":");
    const version = Number(entry.slice(0, sep));
    if (sep <= 0 || !Number.isInteger(version) || version < 1)
      throw new Error("SIGNET_FIELD_KEYS entry must be version:base64key");
    const key = Buffer.from(entry.slice(sep + 1), "base64");
    if (key.length !== KEY_BYTES)
      throw new Error(`SIGNET_FIELD_KEYS version ${version} is not 32 bytes`);
    keys.set(version, key);
  }
  if (keys.size === 0) throw new Error("SIGNET_FIELD_KEYS has no keys");
  return keys;
};

const aad = (fieldId: string) => Buffer.from(`signet:field:${fieldId}`);

/** A cipher over the given key list (unset or empty: unavailable) */
export const createFieldCipher = (raw: string | undefined): FieldCipher => {
  const keys = raw?.trim() ? parseFieldKeys(raw) : null;
  const current = keys ? Math.max(...keys.keys()) : 0;

  return {
    available: keys !== null,
    encrypt: (plaintext, fieldId) => {
      const key = keys?.get(current);
      if (!key) throw new FieldCipherUnavailableError();
      const nonce = randomBytes(NONCE_BYTES);
      const cipher = createCipheriv(ALGORITHM, key, nonce);
      cipher.setAAD(aad(fieldId));
      const body = Buffer.concat([
        cipher.update(plaintext, "utf8"),
        cipher.final(),
      ]);
      return {
        ciphertext: Buffer.concat([nonce, body, cipher.getAuthTag()]).toString(
          "base64",
        ),
        keyVersion: current,
      };
    },
    decrypt: (sealed, fieldId) => {
      if (!keys) throw new FieldCipherUnavailableError();
      const key = keys.get(sealed.keyVersion);
      if (!key) throw new Error(`no field key version ${sealed.keyVersion}`);
      const bytes = Buffer.from(sealed.ciphertext, "base64");
      if (bytes.length < NONCE_BYTES + TAG_BYTES)
        throw new Error("sealed value too short");
      const decipher = createDecipheriv(
        ALGORITHM,
        key,
        bytes.subarray(0, NONCE_BYTES),
      );
      decipher.setAAD(aad(fieldId));
      decipher.setAuthTag(bytes.subarray(bytes.length - TAG_BYTES));
      return Buffer.concat([
        decipher.update(bytes.subarray(NONCE_BYTES, bytes.length - TAG_BYTES)),
        decipher.final(),
      ]).toString("utf8");
    },
  };
};

let active: FieldCipher = createFieldCipher(process.env.SIGNET_FIELD_KEYS);

if (!active.available) {
  console.warn(
    "SIGNET_FIELD_KEYS not set, sensitive fields disabled (documents with one cannot be sent or signed)",
  );
}

/** The cipher for this deployment */
export const fieldCipher = (): FieldCipher => active;

/** Override the cipher (tests) */
export const setFieldCipher = (cipher: FieldCipher): void => {
  active = cipher;
};

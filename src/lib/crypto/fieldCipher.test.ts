import { describe, expect, test } from "bun:test";
import {
  createFieldCipher,
  FieldCipherUnavailableError,
  parseFieldKeys,
} from "./fieldCipher.ts";

const key = (fill: number) => Buffer.alloc(32, fill).toString("base64");

describe("field cipher", () => {
  test("round-trips a value under the current key", () => {
    const cipher = createFieldCipher(`1:${key(1)}`);
    const sealed = cipher.encrypt("123-45-6789", "field-a");
    expect(sealed.keyVersion).toBe(1);
    expect(sealed.ciphertext).not.toContain("123-45-6789");
    expect(cipher.decrypt(sealed, "field-a")).toBe("123-45-6789");
  });

  test("uses a fresh nonce for every encryption", () => {
    const cipher = createFieldCipher(`1:${key(1)}`);
    const a = cipher.encrypt("12-3456789", "field-a");
    const b = cipher.encrypt("12-3456789", "field-a");
    expect(a.ciphertext).not.toBe(b.ciphertext);
  });

  test("refuses a ciphertext moved to another field", () => {
    const cipher = createFieldCipher(`1:${key(1)}`);
    const sealed = cipher.encrypt("123-45-6789", "field-a");
    expect(() => cipher.decrypt(sealed, "field-b")).toThrow();
  });

  test("refuses a tampered ciphertext", () => {
    const cipher = createFieldCipher(`1:${key(1)}`);
    const sealed = cipher.encrypt("123-45-6789", "field-a");
    const bytes = Buffer.from(sealed.ciphertext, "base64");
    bytes[bytes.length - 1] = (bytes[bytes.length - 1] ?? 0) ^ 0xff;
    expect(() =>
      cipher.decrypt(
        { ...sealed, ciphertext: bytes.toString("base64") },
        "field-a",
      ),
    ).toThrow();
  });

  test("encrypts with the newest key and still reads older versions", () => {
    const before = createFieldCipher(`1:${key(1)}`);
    const old = before.encrypt("123-45-6789", "field-a");

    const rotated = createFieldCipher(`1:${key(1)},2:${key(2)}`);
    const fresh = rotated.encrypt("98-7654321", "field-b");
    expect(fresh.keyVersion).toBe(2);
    expect(rotated.decrypt(old, "field-a")).toBe("123-45-6789");
    expect(rotated.decrypt(fresh, "field-b")).toBe("98-7654321");
  });

  test("fails closed when no key is configured", () => {
    const cipher = createFieldCipher(undefined);
    expect(cipher.available).toBe(false);
    expect(() => cipher.encrypt("123-45-6789", "field-a")).toThrow(
      FieldCipherUnavailableError,
    );
  });

  test("rejects keys that are not 32 bytes", () => {
    expect(() =>
      parseFieldKeys(`1:${Buffer.alloc(16).toString("base64")}`),
    ).toThrow();
    expect(() => parseFieldKeys("nope")).toThrow();
  });
});

import { describe, expect, test } from "bun:test";
import {
  maskSensitive,
  normalizeSensitive,
  sensitiveFormatOrNull,
} from "./sensitive.ts";

describe("sensitive formats", () => {
  test("normalizes an SSN with or without dashes", () => {
    expect(normalizeSensitive("ssn", "123456789")).toBe("123-45-6789");
    expect(normalizeSensitive("ssn", "123-45-6789")).toBe("123-45-6789");
    expect(normalizeSensitive("ssn", " 123 45 6789 ")).toBe("123-45-6789");
  });

  test("refuses numbers that are not SSNs", () => {
    expect(normalizeSensitive("ssn", "12345678")).toBeNull();
    expect(normalizeSensitive("ssn", "000-12-3456")).toBeNull();
    expect(normalizeSensitive("ssn", "666-12-3456")).toBeNull();
    expect(normalizeSensitive("ssn", "912-34-5678")).toBeNull();
    expect(normalizeSensitive("ssn", "123-00-4567")).toBeNull();
    expect(normalizeSensitive("ssn", "123-45-0000")).toBeNull();
    expect(normalizeSensitive("ssn", "abc-de-fghi")).toBeNull();
  });

  test("normalizes an EIN", () => {
    expect(normalizeSensitive("ein", "123456789")).toBe("12-3456789");
    expect(normalizeSensitive("ein", "12-3456789")).toBe("12-3456789");
    expect(normalizeSensitive("ein", "1234567890")).toBeNull();
    expect(normalizeSensitive("ein", "00-1234567")).toBeNull();
  });

  test("masks all but the last four digits", () => {
    expect(maskSensitive("123-45-6789")).toBe("***-**-6789");
    expect(maskSensitive("12-3456789")).toBe("**-***6789");
    expect(maskSensitive("A1B2C3D4E5")).toBe("******D4E5");
    expect(maskSensitive("1234")).toBe("****");
  });

  test("only knows the supported formats", () => {
    expect(sensitiveFormatOrNull("ssn")).toBe("ssn");
    expect(sensitiveFormatOrNull("ein")).toBe("ein");
    expect(sensitiveFormatOrNull("phone")).toBeNull();
    expect(sensitiveFormatOrNull(null)).toBeNull();
  });
});

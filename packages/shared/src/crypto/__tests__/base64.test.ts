import { describe, expect, it } from "vitest";
import {
  Base64Url,
  fromBase64NoPad,
  toBase64,
  fromBase64Url,
  toBase64NoPad,
  toBase64Url,
} from "../base64.ts";

describe("base64url", () => {
  it("round-trips bytes of every length without padding", () => {
    for (let n = 0; n < 40; n++) {
      const bytes = Uint8Array.from({ length: n }, (_, i) => (i * 37 + n) % 256);
      const text = toBase64Url(bytes);
      expect(text).not.toMatch(/[=+/]/);
      expect(fromBase64Url(text)).toEqual(bytes);
    }
  });

  it("uses the url-safe alphabet", () => {
    expect(toBase64Url(new Uint8Array([0xfb, 0xff]))).toBe("-_8");
  });

  it("round-trips a large input", () => {
    const bytes = new Uint8Array(200_000).map((_, i) => i % 251);
    expect(fromBase64Url(toBase64Url(bytes))).toEqual(bytes);
  });

  it("refuses text that is not base64url", () => {
    expect(() => fromBase64Url("a+b")).toThrow("Not base64url");
    expect(() => fromBase64Url("abcde")).toThrow("Not base64url");
  });

  it("validates with the Base64Url companion", () => {
    expect(Base64Url.type("-_8")).toBe("-_8");
    expect(typeof Base64Url.type("a=")).not.toBe("string");
    expect(typeof Base64Url.type("abcde")).not.toBe("string");
    // Empty is zero bytes to the decoder, but never a valid key, signature or id.
    expect(fromBase64Url("")).toEqual(new Uint8Array());
    expect(typeof Base64Url.type("")).not.toBe("string");
  });
});

describe("base64 without padding", () => {
  it("round-trips and drops the padding", () => {
    const bytes = new Uint8Array([1, 2, 3, 4]);
    expect(toBase64NoPad(bytes)).toBe("AQIDBA");
    expect(fromBase64NoPad("AQIDBA")).toEqual(bytes);
    expect(fromBase64NoPad("AQIDBA==")).toEqual(bytes);
  });

  it("refuses text that is not base64", () => {
    expect(() => fromBase64NoPad("a_b")).toThrow("Not base64");
  });
});

describe("toBase64", () => {
  it("pads, as JSON APIs expect", () => {
    expect(toBase64(new Uint8Array([1]))).toBe("AQ==");
    expect(toBase64(new Uint8Array([1, 2]))).toBe("AQI=");
    expect(fromBase64NoPad(toBase64(new Uint8Array([250, 251, 252])))).toEqual(
      new Uint8Array([250, 251, 252]),
    );
  });
});

import { describe, expect, it } from "vitest";
import {
  hashShortPassword,
  SHORT_PASSWORD_PARAMS,
  ShortPasswordHash,
  shortPasswordProblem,
  verifyShortPassword,
} from "../shortPassword.ts";

/** Cheap parameters so the tests run quickly; production uses SHORT_PASSWORD_PARAMS. */
const CHEAP = { m: 64, t: 1, p: 1 };

describe("short passwords", () => {
  it("defaults to OWASP's minimum argon2id configuration", () => {
    expect(SHORT_PASSWORD_PARAMS).toEqual({ m: 19456, t: 2, p: 1 });
  });

  it("produces a PHC string with the parameters it used", async () => {
    const hash = await hashShortPassword("1234", CHEAP);
    expect(hash).toMatch(/^\$argon2id\$v=19\$m=64,t=1,p=1\$[A-Za-z0-9+/]+\$[A-Za-z0-9+/]+$/);
    expect(typeof ShortPasswordHash.type(hash)).toBe("string");
  });

  it("salts every hash", async () => {
    expect(await hashShortPassword("1234", CHEAP)).not.toBe(await hashShortPassword("1234", CHEAP));
  });

  it("verifies the right password and refuses a wrong one", async () => {
    const hash = await hashShortPassword("2468", CHEAP);
    await expect(verifyShortPassword("2468", hash)).resolves.toBe(true);
    await expect(verifyShortPassword("2469", hash)).resolves.toBe(false);
  });

  it("treats NFKC-equivalent passwords as the same", async () => {
    const hash = await hashShortPassword("ｃａｆé1", CHEAP);
    await expect(verifyShortPassword("café1", hash)).resolves.toBe(true);
  });

  it("returns false for a malformed hash", async () => {
    await expect(verifyShortPassword("1234", "$argon2i$nope")).resolves.toBe(false);
  });

  it("refuses passwords that are too short or too long", async () => {
    expect(shortPasswordProblem("123")).toBe("Use at least 4 characters.");
    expect(shortPasswordProblem("x".repeat(65))).toBe("Use at most 64 characters.");
    expect(shortPasswordProblem("1234")).toBeUndefined();
    await expect(hashShortPassword("12", CHEAP)).rejects.toThrow("Use at least 4 characters.");
  });
});

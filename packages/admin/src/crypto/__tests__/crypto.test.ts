import { describe, expect, it } from "vitest";
import { hashPassword, passwordProblem, verifyPassword } from "../password.ts";
import { loadSecretBox, SecretBox, type KeyStore } from "../secretBox.ts";
import {
  fromBase32,
  generateTotpSecret,
  matchTotp,
  otpauthUri,
  toBase32,
  totpCode,
  totpStep,
} from "../totp.ts";

/** Cheap argon2id settings, so the tests do not take seconds. */
const CHEAP = { m: 64, t: 1, p: 1 };

/** The RFC 6238 SHA-1 test secret, "12345678901234567890". */
const RFC_SECRET = "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ";

describe("passwords", () => {
  it("accepts the right password and refuses a wrong one", async () => {
    const hash = await hashPassword("correct horse battery", CHEAP);

    expect(hash).toMatch(/^\$argon2id\$v=19\$m=64,t=1,p=1\$/);
    await expect(verifyPassword("correct horse battery", hash)).resolves.toBe(true);
    await expect(verifyPassword("correct horse battery!", hash)).resolves.toBe(false);
  });

  it("refuses a short password", async () => {
    expect(passwordProblem("too short")).toBe("Use at least 12 characters.");
    await expect(hashPassword("too short", CHEAP)).rejects.toThrow("at least 12");
  });

  it("is false for a malformed hash", async () => {
    await expect(verifyPassword("correct horse battery", "not a hash")).resolves.toBe(false);
  });
});

describe("TOTP", () => {
  it("encodes and decodes base32", () => {
    const bytes = new TextEncoder().encode("12345678901234567890");

    expect(toBase32(bytes)).toBe(RFC_SECRET);
    expect(fromBase32(RFC_SECRET.toLowerCase())).toEqual(bytes);
    expect(fromBase32("not base32!")).toBeUndefined();
  });

  it.each([
    [59_000, "287082"],
    [1_111_111_109_000, "081804"],
    [1_234_567_890_000, "005924"],
    [20_000_000_000_000, "353130"],
  ])("makes the RFC 6238 code at %i ms", (now, code) => {
    expect(totpCode(RFC_SECRET, now)).toBe(code);
  });

  it("accepts a code one step either side of now, and says which step", () => {
    const now = 1_234_567_890_000;
    const step = totpStep(now);

    expect(matchTotp(RFC_SECRET, totpCode(RFC_SECRET, now - 30_000), now)).toBe(step - 1);
    expect(matchTotp(RFC_SECRET, totpCode(RFC_SECRET, now + 30_000), now)).toBe(step + 1);
    expect(matchTotp(RFC_SECRET, totpCode(RFC_SECRET, now - 90_000), now)).toBeUndefined();
    expect(matchTotp(RFC_SECRET, "12345", now)).toBeUndefined();
  });

  it("makes 32-character secrets", () => {
    expect(generateTotpSecret()).toMatch(/^[A-Z2-7]{32}$/);
  });

  it("writes the link an authenticator app scans", () => {
    expect(otpauthUri("ABC", "root", "Recipe Book")).toBe(
      "otpauth://totp/Recipe%20Book%3Aroot?secret=ABC&issuer=Recipe+Book&algorithm=SHA1&digits=6&period=30",
    );
  });
});

function memoryStore(): KeyStore & { data: Map<string, Uint8Array> } {
  const data = new Map<string, Uint8Array>();
  return {
    data,
    load: async (key) => data.get(key) ?? null,
    saveIfAbsent: async (key, value) => {
      if (data.has(key)) return false;
      data.set(key, value);
      return true;
    },
  };
}

describe("SecretBox", () => {
  it("opens what it sealed", () => {
    const box = SecretBox.generate();

    expect(box.open(box.seal("JBSWY3DPEHPK3PXP"))).toBe("JBSWY3DPEHPK3PXP");
  });

  it("cannot open what another key sealed, or a changed box", () => {
    const sealed = SecretBox.generate().seal("secret");
    const box = SecretBox.generate();
    const mine = box.seal("secret");

    expect(box.open(sealed)).toBeUndefined();
    expect(box.open(`${mine.slice(0, -2)}AA`)).toBeUndefined();
    expect(box.open("v1.nonsense")).toBeUndefined();
  });

  it("keeps its key in the store and reads it back", async () => {
    const store = memoryStore();
    const first = await loadSecretBox(store);
    const second = await loadSecretBox(store);

    expect(second.open(first.seal("kept"))).toBe("kept");
  });

  it("makes one key when instances start together on a new server", async () => {
    const store = memoryStore();

    const [first, second, third] = await Promise.all([
      loadSecretBox(store),
      loadSecretBox(store),
      loadSecretBox(store),
    ]);

    const sealed = first.seal("shared");
    expect(second.open(sealed)).toBe("shared");
    expect(third.open(sealed)).toBe("shared");
    expect((await loadSecretBox(store)).open(sealed)).toBe("shared");
  });

  it("refuses to replace a key it cannot read", async () => {
    const store = memoryStore();
    store.data.set("admin-secret-box-key", new TextEncoder().encode("{}"));

    await expect(loadSecretBox(store)).rejects.toThrow("invalid");
    expect(new TextDecoder().decode(store.data.get("admin-secret-box-key"))).toBe("{}");
  });
});

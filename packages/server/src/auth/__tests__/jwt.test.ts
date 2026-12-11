import { fixedId, toBase64Url, UserId } from "@recipe-book/shared";
import { describe, expect, it } from "vitest";
import { ml_dsa65 } from "@noble/post-quantum/ml-dsa.js";
import { issueAccessToken, signJwt, verifyJwt } from "../jwt.ts";
import { SigningKeyRing } from "../signingKeys.ts";

const issuer = "https://sync.example.com";
const userId = fixedId(UserId, "user-1");
const now = 1_800_000_000_000;
const ring = SigningKeyRing.generate(now);

function issue(overrides: Partial<{ now: number; ttl_seconds: number }> = {}) {
  return issueAccessToken(ring, { issuer, user_id: userId, ttl_seconds: 3600, now, ...overrides });
}

const verifyOptions = { issuer, audience: issuer, now };

function encode(value: unknown): string {
  return toBase64Url(new TextEncoder().encode(JSON.stringify(value)));
}

describe("access tokens", () => {
  it("issues a token that verifies, with claims in seconds", () => {
    const { token, claims } = issue();
    expect(claims).toMatchObject({
      iss: issuer,
      aud: issuer,
      sub: userId,
      iat: now / 1000,
      exp: now / 1000 + 3600,
      scope: "sync",
    });
    expect(verifyJwt(token, ring, verifyOptions)).toEqual({ ok: true, claims });
  });

  it("names ML-DSA-65 and the signing key in its header", () => {
    const [header] = issue().token.split(".");
    expect(JSON.parse(Buffer.from(header ?? "", "base64url").toString())).toEqual({
      alg: "ML-DSA-65",
      typ: "JWT",
      kid: ring.current().kid,
    });
  });

  it("signs exactly the claims it is given", () => {
    const { claims } = issue();
    const token = signJwt(claims, ring.current());
    expect(verifyJwt(token, ring, verifyOptions)).toEqual({ ok: true, claims });
  });

  it("is small enough for two cookies", () => {
    expect(issue().token.length).toBeLessThan(6000);
  });

  it("refuses an expired token", () => {
    const { token } = issue();
    expect(verifyJwt(token, ring, { ...verifyOptions, now: now + 3600_000 + 61_000 })).toEqual({
      ok: false,
      reason: "token expired",
    });
  });

  it("refuses a token issued in the future", () => {
    const { token } = issue({ now: now + 120_000 });
    expect(verifyJwt(token, ring, verifyOptions)).toEqual({
      ok: false,
      reason: "token issued in the future",
    });
  });

  it("refuses a token for another issuer or audience", () => {
    const { token } = issue();
    expect(verifyJwt(token, ring, { ...verifyOptions, issuer: "https://other" })).toMatchObject({
      reason: "wrong issuer",
    });
    expect(verifyJwt(token, ring, { ...verifyOptions, audience: "https://other" })).toMatchObject({
      reason: "wrong audience",
    });
  });

  it("refuses a token signed by a key not in the ring", () => {
    const other = SigningKeyRing.generate(now);
    const { token } = issueAccessToken(other, { issuer, user_id: userId, ttl_seconds: 60, now });
    expect(verifyJwt(token, ring, verifyOptions)).toEqual({
      ok: false,
      reason: "unknown signing key",
    });
  });

  it("refuses edited claims", () => {
    const { token, claims } = issue();
    const [header, , signature] = token.split(".");
    const forged = `${header}.${encode({ ...claims, sub: fixedId(UserId, "someone") })}.${signature}`;
    expect(verifyJwt(forged, ring, verifyOptions)).toEqual({ ok: false, reason: "bad signature" });
  });

  it("refuses alg none and other algorithms", () => {
    const { claims } = issue();
    for (const alg of ["none", "HS256", "ML-DSA-44"]) {
      const forged = `${encode({ alg, typ: "JWT", kid: ring.current().kid })}.${encode(claims)}.`;
      expect(verifyJwt(forged, ring, verifyOptions)).toMatchObject({ ok: false });
    }
  });

  it("refuses claims that do not validate even when signed", () => {
    const input = `${encode({ alg: "ML-DSA-65", typ: "JWT", kid: ring.current().kid })}.${encode({ ...issue().claims, sub: 42 })}`;
    const signature = ml_dsa65.sign(new TextEncoder().encode(input), ring.current().secret_key);
    const token = `${input}.${toBase64Url(signature)}`;
    expect(verifyJwt(token, ring, verifyOptions)).toMatchObject({
      ok: false,
      reason: expect.stringMatching(/^bad claims/),
    });
  });

  it.each(["", "a.b", "a.b.c.d", "!!.!!.!!", "x".repeat(9000)])(
    "refuses the malformed token %#",
    (token) => {
      expect(verifyJwt(token, ring, verifyOptions).ok).toBe(false);
    },
  );
});

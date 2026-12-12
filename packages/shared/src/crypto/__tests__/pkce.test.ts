import { describe, expect, it } from "vitest";
import { createPkcePair, pkceChallenge } from "../pkce.ts";

describe("PKCE", () => {
  it("matches the RFC 7636 appendix B example", () => {
    expect(pkceChallenge("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk")).toBe(
      "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM",
    );
  });

  it("makes a fresh 43-character verifier with its S256 challenge", () => {
    const a = createPkcePair();
    const b = createPkcePair();
    expect(a.code_verifier).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(a.code_challenge).toBe(pkceChallenge(a.code_verifier));
    expect(b.code_verifier).not.toBe(a.code_verifier);
  });
});

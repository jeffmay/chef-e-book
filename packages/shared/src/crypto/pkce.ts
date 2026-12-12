import { sha256 } from "@noble/hashes/sha2.js";
import { randomBytes } from "@noble/hashes/utils.js";
import { toBase64Url } from "./base64.ts";

/** A PKCE pair (RFC 7636): the verifier the client keeps, and the S256 challenge it sends first. */
export type PkcePair = {
  code_verifier: string;
  code_challenge: string;
};

/** The S256 challenge for a verifier: base64url SHA-256 of its ASCII bytes. */
export function pkceChallenge(verifier: string): string {
  return toBase64Url(sha256(new TextEncoder().encode(verifier)));
}

/** A fresh verifier (32 random bytes, 43 base64url characters) and its challenge. */
export function createPkcePair(): PkcePair {
  const verifier = toBase64Url(randomBytes(32));
  return { code_verifier: verifier, code_challenge: pkceChallenge(verifier) };
}

import { ml_dsa65 } from "@noble/post-quantum/ml-dsa.js";
import { Companion, DeviceId, fromBase64Url, toBase64Url, UserId } from "@recipe-book/shared";
import { type } from "arktype";
import { nanoid } from "nanoid";
import type { ReadonlyDeep } from "type-fest";
import type { SigningKey, SigningKeyRing } from "./signingKeys.ts";
import { TOKEN_ALGORITHM, type VerifyKeyRing } from "./verifyKeys.ts";

/** Larger tokens are refused before any parsing: a real one is about 4.6 KB. */
export const MAX_TOKEN_LENGTH = 8192;
/** Clock difference tolerated between this server and whoever signed or checks a token. */
const LEEWAY_SECONDS = 60;

const JwtHeader = Companion(
  "JwtHeader",
  type({ alg: type.unit(TOKEN_ALGORITHM), typ: "'JWT'", kid: "string > 0" }),
);

/**
 * The claims of an access token. `iat`, `exp` and `nbf` are JWT NumericDates — whole **seconds**
 * since the epoch (RFC 7519 §2), not the milliseconds the rest of the app uses — so that any JWT
 * library reads them correctly.
 */
export const AccessTokenClaims = Companion(
  "AccessTokenClaims",
  type({
    iss: "string > 0",
    sub: UserId.type,
    aud: "string > 0",
    iat: "number.integer",
    exp: "number.integer",
    jti: "string > 0",
    scope: "string",
    "device_id?": DeviceId.type,
  }),
);
export type AccessTokenClaims = typeof AccessTokenClaims.type.infer;

const encoder = new TextEncoder();
const decoder = new TextDecoder();

function encodeJson(value: unknown): string {
  return toBase64Url(encoder.encode(JSON.stringify(value)));
}

function decodeJson(part: string): unknown {
  return JSON.parse(decoder.decode(fromBase64Url(part)));
}

/** Signs `claims` as a JWS compact JWT with `key`. */
export function signJwt(
  claims: ReadonlyDeep<AccessTokenClaims>,
  key: ReadonlyDeep<SigningKey>,
): string {
  const signingInput = `${encodeJson({ alg: TOKEN_ALGORITHM, typ: "JWT", kid: key.kid })}.${encodeJson(claims)}`;
  const signature = ml_dsa65.sign(encoder.encode(signingInput), key.secret_key);
  return `${signingInput}.${toBase64Url(signature)}`;
}

export type IssueAccessTokenInput = {
  issuer: string;
  user_id: UserId;
  ttl_seconds: number;
  scope?: string;
  device_id?: DeviceId;
  now?: number;
};

/** Issues a new access token for a user, signed with the ring's current key. */
export function issueAccessToken(
  ring: SigningKeyRing,
  input: ReadonlyDeep<IssueAccessTokenInput>,
): { token: string; claims: AccessTokenClaims } {
  const iat = Math.floor((input.now ?? Date.now()) / 1000);
  const claims: AccessTokenClaims = {
    iss: input.issuer,
    sub: input.user_id,
    aud: input.issuer,
    iat,
    exp: iat + input.ttl_seconds,
    jti: nanoid(),
    scope: input.scope ?? "sync",
    ...(input.device_id !== undefined ? { device_id: input.device_id } : {}),
  };
  return { token: signJwt(claims, ring.current()), claims };
}

export type VerifyJwtOptions = {
  issuer: string;
  audience: string;
  now?: number;
};

/** Why a token is refused when it names a key the ring lacks (maybe one made since it was read). */
export const UNKNOWN_KEY_REASON = "unknown signing key";

export type JwtVerification =
  { ok: true; claims: AccessTokenClaims } | { ok: false; reason: string };

/**
 * Checks a token: its shape, that its header names exactly ML-DSA-65 and one of the ring's keys
 * (so no `alg: none` or algorithm swap can get through), the signature, and the issuer, audience
 * and validity window. Never throws.
 */
export function verifyJwt(
  token: string,
  ring: VerifyKeyRing,
  options: ReadonlyDeep<VerifyJwtOptions>,
): JwtVerification {
  if (token.length > MAX_TOKEN_LENGTH) return { ok: false, reason: "token too large" };
  const parts = token.split(".");
  const [headerPart, claimsPart, signaturePart] = parts;
  if (
    parts.length !== 3 ||
    headerPart === undefined ||
    claimsPart === undefined ||
    signaturePart === undefined
  ) {
    return { ok: false, reason: "not a JWS compact token" };
  }

  let header: unknown;
  let rawClaims: unknown;
  let signature: Uint8Array;
  try {
    header = decodeJson(headerPart);
    rawClaims = decodeJson(claimsPart);
    signature = fromBase64Url(signaturePart);
  } catch {
    return { ok: false, reason: "malformed token" };
  }

  const parsedHeader = JwtHeader.type(header);
  if (parsedHeader instanceof type.errors) {
    return { ok: false, reason: `unacceptable header: ${parsedHeader.summary}` };
  }
  const key = ring.find(parsedHeader.kid);
  if (key === undefined) return { ok: false, reason: UNKNOWN_KEY_REASON };
  if (signature.length !== ml_dsa65.lengths.signature)
    return { ok: false, reason: "bad signature" };
  let valid: boolean;
  try {
    valid = ml_dsa65.verify(
      signature,
      encoder.encode(`${headerPart}.${claimsPart}`),
      key.public_key,
    );
  } catch {
    valid = false;
  }
  if (!valid) return { ok: false, reason: "bad signature" };

  const claims = AccessTokenClaims.type(rawClaims);
  if (claims instanceof type.errors) return { ok: false, reason: `bad claims: ${claims.summary}` };
  if (claims.iss !== options.issuer) return { ok: false, reason: "wrong issuer" };
  if (claims.aud !== options.audience) return { ok: false, reason: "wrong audience" };
  const now = Math.floor((options.now ?? Date.now()) / 1000);
  if (claims.exp + LEEWAY_SECONDS <= now) return { ok: false, reason: "token expired" };
  if (claims.iat - LEEWAY_SECONDS > now) return { ok: false, reason: "token issued in the future" };
  return { ok: true, claims };
}

import type { UserId } from "@recipe-book/shared";
import type { ReadonlyDeep } from "type-fest";
import { readAccessTokenCookie } from "../auth/cookies.ts";
import { verifyJwt, type AccessTokenClaims } from "../auth/jwt.ts";
import type { SigningKeyRing } from "../auth/signingKeys.ts";

export type Authenticated = {
  user_id: UserId;
  claims: AccessTokenClaims;
  via: "bearer" | "cookie";
};

export type RequireUserOptions = {
  ring: () => SigningKeyRing;
  /** This server's `PUBLIC_URL`, the issuer and audience of its tokens. */
  issuer: string;
  /** Web origins allowed to make cookie-authenticated changes (`CORS_ORIGINS`). */
  allowedOrigins: readonly string[];
  /** The clock tokens are checked against (the server's, injectable for tests). */
  now?: () => number;
};

/** What the check needs to know about a request, whatever framework carries it. */
export type RequestFacts = {
  method: string;
  /** The `Authorization` header. */
  authorization: string | undefined;
  /** The `Cookie` header. */
  cookie: string | undefined;
  /** The `Origin` header. */
  origin: string | undefined;
  /** The user named by the `X-Chefe-User` header, when the client sent one. */
  session_user: string | undefined;
};

/**
 * What to do with the request: carry on with a user (`ok`), carry on without one (`anonymous`, only
 * when a token was not required), or answer with an error (`refused`).
 */
export type AuthOutcome =
  | { kind: "ok"; auth: Authenticated }
  | { kind: "anonymous" }
  | { kind: "refused"; status: 401 | 403; error: string };

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

function bearerToken(authorization: string | undefined): string | undefined {
  if (authorization === undefined) return undefined;
  const match = /^Bearer ([A-Za-z0-9._~+/=-]+)$/.exec(authorization);
  return match?.[1];
}

/**
 * Reads the access token (an `Authorization: Bearer` header, else the token cookies) and checks it.
 * With `required`, a request without a valid token is refused with 401.
 *
 * A cookie is sent by the browser on its own, so a cookie-authenticated change must also come from
 * one of the web app's origins: a page on another site cannot act as the user (CSRF), even where
 * `SameSite` would let the cookie through.
 */
export function authenticateRequest(
  options: ReadonlyDeep<RequireUserOptions>,
  required: boolean,
  request: ReadonlyDeep<RequestFacts>,
): AuthOutcome {
  const bearer = bearerToken(request.authorization);
  const token = bearer ?? readAccessTokenCookie(request.cookie);
  if (token === undefined) {
    if (required) return { kind: "refused", status: 401, error: "Log in to this server first." };
    return { kind: "anonymous" };
  }
  const result = verifyJwt(token, options.ring(), {
    issuer: options.issuer,
    audience: options.issuer,
    ...(options.now !== undefined ? { now: options.now() } : {}),
  });
  if (!result.ok) {
    return { kind: "refused", status: 401, error: `Invalid access token: ${result.reason}` };
  }
  // The browser's cookies are shared by everyone using it: never act for another user.
  if (request.session_user !== undefined && request.session_user !== result.claims.sub) {
    if (required) {
      return {
        kind: "refused",
        status: 401,
        error: "This session is for another user. Log in again.",
      };
    }
    return { kind: "anonymous" };
  }
  const via = bearer !== undefined ? "bearer" : "cookie";
  if (via === "cookie" && !SAFE_METHODS.has(request.method)) {
    if (request.origin === undefined || !options.allowedOrigins.includes(request.origin)) {
      return { kind: "refused", status: 403, error: "This request did not come from the web app." };
    }
  }
  return { kind: "ok", auth: { user_id: result.claims.sub, claims: result.claims, via } };
}

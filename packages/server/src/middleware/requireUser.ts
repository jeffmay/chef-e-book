import { SESSION_USER_HEADER } from "@recipe-book/shared";
import type { UserId } from "@recipe-book/shared";
import type { NextFunction, Request, RequestHandler, Response } from "express";
import type { ReadonlyDeep } from "type-fest";
import { readAccessTokenCookie } from "../auth/cookies.ts";
import { verifyJwt, type AccessTokenClaims } from "../auth/jwt.ts";
import type { SigningKeyRing } from "../auth/signingKeys.ts";

export type Authenticated = {
  user_id: UserId;
  claims: AccessTokenClaims;
  via: "bearer" | "cookie";
};

const authenticated = new WeakMap<Request, Authenticated>();

/** The user `requireUser` authenticated for this request. Throws if it did not run. */
export function authOf(req: Request): Authenticated {
  const auth = authenticated.get(req);
  if (auth === undefined) throw new Error("requireUser did not run for this request");
  return auth;
}

/** The user a request carries a valid token for, without requiring one. */
export function optionalAuthOf(req: Request): Authenticated | undefined {
  return authenticated.get(req);
}

export type RequireUserOptions = {
  ring: () => SigningKeyRing;
  /** This server's `PUBLIC_URL`, the issuer and audience of its tokens. */
  issuer: string;
  /** Web origins allowed to make cookie-authenticated changes (`CORS_ORIGINS`). */
  allowedOrigins: readonly string[];
  /** The clock tokens are checked against (the server's, injectable for tests). */
  now?: () => number;
};

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

function bearerToken(req: Request): string | undefined {
  const header = req.headers.authorization;
  if (header === undefined) return undefined;
  const match = /^Bearer ([A-Za-z0-9._~+/=-]+)$/.exec(header);
  return match?.[1];
}

/**
 * Reads the access token (an `Authorization: Bearer` header, else the token cookies) and checks it.
 * With `required`, a request without a valid token gets 401.
 *
 * A cookie is sent by the browser on its own, so a cookie-authenticated change must also come from
 * one of the web app's origins: a page on another site cannot act as the user (CSRF), even where
 * `SameSite` would let the cookie through.
 */
export function createAuthenticate(
  options: ReadonlyDeep<RequireUserOptions>,
  required: boolean,
): RequestHandler {
  const allowed = new Set(options.allowedOrigins);
  return (req: Request, res: Response, next: NextFunction) => {
    const bearer = bearerToken(req);
    const token = bearer ?? readAccessTokenCookie(req);
    if (token === undefined) {
      if (required) {
        res.status(401).json({ error: "Log in to this server first." });
        return;
      }
      next();
      return;
    }
    const result = verifyJwt(token, options.ring(), {
      issuer: options.issuer,
      audience: options.issuer,
      ...(options.now !== undefined ? { now: options.now() } : {}),
    });
    if (!result.ok) {
      res.status(401).json({ error: `Invalid access token: ${result.reason}` });
      return;
    }
    // The browser's cookies are shared by everyone using it: never act for another user.
    const expected = req.headers[SESSION_USER_HEADER.toLowerCase()];
    if (typeof expected === "string" && expected !== result.claims.sub) {
      if (required) {
        res.status(401).json({ error: "This session is for another user. Log in again." });
        return;
      }
      next();
      return;
    }
    const via = bearer !== undefined ? "bearer" : "cookie";
    if (via === "cookie" && !SAFE_METHODS.has(req.method)) {
      const origin = req.headers.origin;
      if (origin === undefined || !allowed.has(origin)) {
        res.status(403).json({ error: "This request did not come from the web app." });
        return;
      }
    }
    authenticated.set(req, { user_id: result.claims.sub, claims: result.claims, via });
    next();
  };
}

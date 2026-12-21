import { Companion, type UserId } from "@recipe-book/shared";
import { type } from "arktype";
import express, { Router, type Request, type Response } from "express";
import {
  clearAuthCookies,
  readRefreshTokenCookie,
  setAccessTokenCookies,
  setRefreshTokenCookie,
} from "../auth/cookies.ts";
import { issueAccessToken } from "../auth/jwt.ts";
import type { AuthServices } from "../auth/services.ts";

/**
 * `delivery: "cookie"` (what the web app sends) puts the tokens only in `HttpOnly` cookies, so page
 * scripts never see them; `"body"` (the default, as OAuth 2 specifies) returns them as JSON for
 * clients that are not browsers.
 */
const Delivery = type("'cookie' | 'body'").default("body");

const TokenRequest = Companion(
  "TokenRequest",
  type.or(
    {
      grant_type: "'authorization_code'",
      code: "string > 0",
      code_verifier: "string > 0",
      client_id: "string > 0",
      delivery: Delivery,
    },
    {
      grant_type: "'refresh_token'",
      "refresh_token?": "string > 0",
      client_id: "string > 0",
      delivery: Delivery,
    },
  ),
);

const LogoutRequest = Companion("LogoutRequest", type({ "refresh_token?": "string" }));

/** An OAuth 2 error response (RFC 6749 §5.2). */
function oauthError(res: Response, status: number, error: string, description: string): void {
  res.status(status).json({ error, error_description: description });
}

/**
 * The OAuth 2 token endpoint (authorization code with PKCE, and refresh tokens) and logout.
 * Access tokens are ML-DSA-65 JWTs; refresh tokens are opaque and replaced on every use.
 */
export function createOAuthRouter(services: AuthServices): Router {
  const router = Router();
  router.use(express.urlencoded({ extended: false }));
  router.use((_req: Request, res: Response, next) => {
    res.setHeader("Cache-Control", "no-store");
    next();
  });

  async function respondWithTokens(
    res: Response,
    userId: UserId,
    refreshToken: string,
    delivery: "cookie" | "body",
  ): Promise<void> {
    const { token, claims } = issueAccessToken(services.ring(), {
      issuer: services.issuer,
      user_id: userId,
      ttl_seconds: services.access_ttl_seconds,
      now: services.now(),
    });
    const base = {
      token_type: "Bearer",
      expires_in: services.access_ttl_seconds,
      scope: claims.scope,
      user_id: userId,
    };
    if (delivery === "cookie") {
      setAccessTokenCookies(res, token, services.cookies, services.access_ttl_seconds * 1000);
      setRefreshTokenCookie(res, refreshToken, services.cookies, services.refresh_ttl_ms);
      res.json(base);
    } else {
      res.json({ ...base, access_token: token, refresh_token: refreshToken });
    }
  }

  router.post("/token", async (req: Request, res: Response) => {
    const body = TokenRequest.type(req.body);
    if (body instanceof type.errors) {
      return oauthError(res, 400, "invalid_request", body.summary);
    }
    if (body.client_id !== services.client_id) {
      return oauthError(res, 401, "invalid_client", "Unknown client.");
    }
    if (body.grant_type === "authorization_code") {
      const userId = await services.codes.redeem(body.code, body.client_id, body.code_verifier);
      if (userId === undefined) {
        return oauthError(res, 400, "invalid_grant", "The code is not valid for this verifier.");
      }
      const refreshToken = await services.refresh.issue(userId, body.client_id);
      return respondWithTokens(res, userId, refreshToken, body.delivery);
    }
    const presented = body.refresh_token ?? readRefreshTokenCookie(req);
    if (presented === undefined) {
      return oauthError(res, 400, "invalid_request", "No refresh token.");
    }
    const rotated = await services.refresh.rotate(presented, body.client_id);
    // A user removed from this server keeps no session here, whatever tokens they still hold
    const removed =
      rotated !== undefined && (await services.users.loadState(rotated.user_id)) === null;
    if (removed) await services.refresh.revoke(rotated.token);
    if (rotated === undefined || removed) {
      clearAuthCookies(res, services.cookies);
      return oauthError(res, 400, "invalid_grant", "The refresh token is not valid.");
    }
    return respondWithTokens(res, rotated.user_id, rotated.token, body.delivery);
  });

  router.post("/logout", async (req: Request, res: Response) => {
    const body = LogoutRequest.type(req.body ?? {});
    const presented =
      (body instanceof type.errors ? undefined : body.refresh_token) ?? readRefreshTokenCookie(req);
    if (presented !== undefined) await services.refresh.revoke(presented);
    clearAuthCookies(res, services.cookies);
    res.status(204).end();
  });

  return router;
}

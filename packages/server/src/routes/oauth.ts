import { Companion, type UserId } from "@recipe-book/shared";
import { type } from "arktype";
import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import {
  clearAuthCookies,
  readRefreshTokenCookie,
  setAccessTokenCookies,
  setRefreshTokenCookie,
} from "../auth/cookies.ts";
import { issueAccessToken } from "../auth/jwt.ts";
import type { AuthServices } from "../auth/services.ts";
import { MAX_BODY_BYTES, readBody } from "../http/readBody.ts";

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
function oauthError(
  c: Context,
  status: ContentfulStatusCode,
  error: string,
  description: string,
): Response {
  return c.json({ error, error_description: description }, status);
}

/**
 * The OAuth 2 token endpoint (authorization code with PKCE, and refresh tokens) and logout.
 * Access tokens are ML-DSA-65 JWTs; refresh tokens are opaque and replaced on every use.
 */
export function createOAuthRoutes(services: AuthServices): Hono {
  const routes = new Hono();
  routes.use(bodyLimit({ maxSize: MAX_BODY_BYTES }));
  routes.use(async (c, next) => {
    c.header("Cache-Control", "no-store");
    await next();
  });

  function respondWithTokens(
    c: Context,
    userId: UserId,
    refreshToken: string,
    delivery: "cookie" | "body",
  ): Response {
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
      setAccessTokenCookies(c, token, services.cookies, services.access_ttl_seconds * 1000);
      setRefreshTokenCookie(c, refreshToken, services.cookies, services.refresh_ttl_ms);
      return c.json(base);
    }
    return c.json({ ...base, access_token: token, refresh_token: refreshToken });
  }

  routes.post("/token", async (c) => {
    const read = await readBody(c);
    if (!read.ok) return oauthError(c, 400, "invalid_request", read.error);
    const body = TokenRequest.type(read.body);
    if (body instanceof type.errors) {
      return oauthError(c, 400, "invalid_request", body.summary);
    }
    if (body.client_id !== services.client_id) {
      return oauthError(c, 401, "invalid_client", "Unknown client.");
    }
    if (body.grant_type === "authorization_code") {
      const userId = await services.codes.redeem(body.code, body.client_id, body.code_verifier);
      if (userId === undefined) {
        return oauthError(c, 400, "invalid_grant", "The code is not valid for this verifier.");
      }
      const refreshToken = await services.refresh.issue(userId, body.client_id);
      return respondWithTokens(c, userId, refreshToken, body.delivery);
    }
    const presented = body.refresh_token ?? readRefreshTokenCookie(c.req.header("Cookie"));
    if (presented === undefined) {
      return oauthError(c, 400, "invalid_request", "No refresh token.");
    }
    const rotated = await services.refresh.rotate(presented, body.client_id);
    // A user removed from this server keeps no session here, whatever tokens they still hold
    const removed =
      rotated !== undefined && (await services.users.loadState(rotated.user_id)) === null;
    if (removed) await services.refresh.revoke(rotated.token);
    if (rotated === undefined || removed) {
      clearAuthCookies(c, services.cookies);
      return oauthError(c, 400, "invalid_grant", "The refresh token is not valid.");
    }
    return respondWithTokens(c, rotated.user_id, rotated.token, body.delivery);
  });

  routes.post("/logout", async (c) => {
    const read = await readBody(c);
    const body = LogoutRequest.type((read.ok ? read.body : undefined) ?? {});
    const presented =
      (body instanceof type.errors ? undefined : body.refresh_token) ??
      readRefreshTokenCookie(c.req.header("Cookie"));
    if (presented !== undefined) await services.refresh.revoke(presented);
    clearAuthCookies(c, services.cookies);
    return c.body(null, 204);
  });

  return routes;
}

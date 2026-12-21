import { SESSION_USER_HEADER } from "@recipe-book/shared";
import type { Context, MiddlewareHandler } from "hono";
import type { ReadonlyDeep } from "type-fest";
import {
  authenticateRequest,
  type Authenticated,
  type RequireUserOptions,
} from "./authenticateRequest.ts";

/** The context variable `createAuthenticate` fills, for routes' `Hono<AuthEnv>`. */
export type AuthEnv = { Variables: { auth: Authenticated | undefined } };

/** The user `createAuthenticate` authenticated for this request. Throws if it did not run. */
export function authOf(c: Context<AuthEnv>): Authenticated {
  const auth = c.get("auth");
  if (auth === undefined) throw new Error("createAuthenticate did not run for this request");
  return auth;
}

/** The user a request carries a valid token for, without requiring one. */
export function optionalAuthOf(c: Context<AuthEnv>): Authenticated | undefined {
  return c.get("auth");
}

/**
 * The token check's options from what a router holds (`ring`, `issuer`, ... and, on the edge, the
 * reload that picks up a rotated key), so every router passes them the same way.
 */
export function authOptionsOf(auth: {
  ring: RequireUserOptions["ring"];
  reload_ring?: RequireUserOptions["reloadRing"];
  issuer: string;
  allowed_origins: readonly string[];
  now: () => number;
}): RequireUserOptions {
  return {
    ring: auth.ring,
    ...(auth.reload_ring !== undefined ? { reloadRing: auth.reload_ring } : {}),
    issuer: auth.issuer,
    allowedOrigins: auth.allowed_origins,
    now: auth.now,
  };
}

/** Checks the request's token (see `authenticateRequest` for the rules). */
export function createAuthenticate(
  options: ReadonlyDeep<RequireUserOptions>,
  required: boolean,
): MiddlewareHandler<AuthEnv> {
  return async (c, next) => {
    const outcome = await authenticateRequest(options, required, {
      method: c.req.method,
      authorization: c.req.header("Authorization"),
      cookie: c.req.header("Cookie"),
      origin: c.req.header("Origin"),
      session_user: c.req.header(SESSION_USER_HEADER),
    });
    if (outcome.kind === "refused") return c.json({ error: outcome.error }, outcome.status);
    c.set("auth", outcome.kind === "ok" ? outcome.auth : undefined);
    await next();
  };
}

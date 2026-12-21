import { SESSION_USER_HEADER } from "@recipe-book/shared";
import type { NextFunction, Request, RequestHandler, Response } from "express";
import type { ReadonlyDeep } from "type-fest";
import {
  authenticateRequest,
  type Authenticated,
  type RequireUserOptions,
} from "./authenticateRequest.ts";

export type { Authenticated, RequireUserOptions };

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

/**
 * The Express form of `authenticateRequest`, for the routers not yet moved to Hono (see
 * `honoAuth.ts`). It goes when the last of them does.
 */
export function createAuthenticate(
  options: ReadonlyDeep<RequireUserOptions>,
  required: boolean,
): RequestHandler {
  return (req: Request, res: Response, next: NextFunction) => {
    const sessionUser = req.headers[SESSION_USER_HEADER.toLowerCase()];
    const outcome = authenticateRequest(options, required, {
      method: req.method,
      authorization: req.headers.authorization,
      cookie: req.headers.cookie,
      origin: req.headers.origin,
      session_user: typeof sessionUser === "string" ? sessionUser : undefined,
    });
    if (outcome.kind === "refused") {
      res.status(outcome.status).json({ error: outcome.error });
      return;
    }
    if (outcome.kind === "ok") authenticated.set(req, outcome.auth);
    next();
  };
}

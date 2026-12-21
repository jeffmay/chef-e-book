import type { AnyCompanion } from "@recipe-book/shared";
import { isInvalid, validate } from "@recipe-book/shared/src/yjs/validation.ts";
import type { AdminMiddleware, AdminRequest, AdminResponse } from "./http.ts";
import type { Argon2idParams } from "@recipe-book/shared";
import type { BookUserDirectory } from "../bookUsers/bookUserDirectory.ts";
import type { SecretBox } from "../crypto/secretBox.ts";
import type { AiJobControl } from "../jobs/aiJobControl.ts";
import type { Db } from "../db/db.ts";
import {
  groupsOfFn,
  hasConsoleCredentials,
  loadMemberships,
  type Memberships,
} from "../serverUsers/admins.ts";
import {
  getServerUser,
  listGrants,
  type ServerUser,
  type StoredGrant,
} from "../serverUsers/serverUserRepository.ts";
import type { GroupId, ServerUserId } from "../types/ids.ts";
import type { AttemptLimiterFactory } from "./attemptLimiter.ts";
import { html, type SafeHtml } from "./html.ts";
import { errorPage } from "./layout.ts";
import { clearSessionCookie, findSession, readCookie, SESSION_COOKIE } from "./sessions.ts";
import type { ClientAddress } from "./clientAddress.ts";
import type { TrustProxy } from "./trustProxy.ts";

export type AdminAppDependencies = {
  db: Db;
  box: SecretBox;
  /** `ADMIN_PUBLIC_URL`: the only origin changes are accepted from, and the base of links. */
  publicUrl: string;
  /**
   * `ADMIN_TRUST_PROXY`: the proxies whose `X-Forwarded-For` names the visitor (Express's
   * `trust proxy`), comma-separated. Defaults to `loopback`. Logins are locked per address, so
   * behind a proxy that is not trusted every admin shares the proxy's address.
   */
  trustProxy?: TrustProxy;
  /**
   * Works out the visitor's address, for the login limiter and the session record. Without it, from
   * the connection under a Node server and `X-Forwarded-For` through `trustProxy`. A platform that
   * names the visitor itself (Netlify's `x-nf-client-connection-ip`) passes its own.
   */
  clientAddress?: ClientAddress;
  now?: () => number;
  /** Cheaper argon2id settings for tests. */
  passwordParams?: Argon2idParams;
  /** The sync server's book users. Without it the console shows only what the database holds. */
  directory?: BookUserDirectory;
  /** The sync server's AI: stops a job's step in flight and lists loaded models. */
  jobControl?: AiJobControl;
  /** Makes the login attempt limiters. Without it they count in this process's memory. */
  limiter?: AttemptLimiterFactory;
};

/** The logged-in admin a request acts for. */
export type AdminContext = {
  user: ServerUser;
  grants: StoredGrant[];
  token: string;
  /** Every form that changes something carries this back. */
  csrf: string;
  memberships: Memberships;
  groupsOf: (id: ServerUserId) => readonly GroupId[];
};

const contexts = new WeakMap<AdminRequest, AdminContext>();

/** The admin `requireAdmin` found for this request. Throws if it did not run. */
export function adminOf(req: AdminRequest): AdminContext {
  const context = contexts.get(req);
  if (context === undefined) throw new Error("requireAdmin did not run for this request");
  return context;
}

/**
 * Lets a request through only with a live session of a server user who may use the console: not
 * disabled, with a password and TOTP, and holding at least one grant. Otherwise a page goes to the
 * login form and anything else gets 403.
 */
export function createRequireAdmin(deps: AdminAppDependencies): AdminMiddleware {
  const now = deps.now ?? Date.now;
  return async (req, res, next) => {
    const token = readCookie(req, SESSION_COOKIE);
    const session = token === undefined ? undefined : await findSession(deps.db, token, now());
    const user =
      session === undefined ? undefined : await getServerUser(deps.db, session.server_user_id);
    const grants = user === undefined ? [] : await listGrants(deps.db, user.id);
    if (
      token === undefined ||
      session === undefined ||
      user === undefined ||
      user.disabled_at !== null ||
      !hasConsoleCredentials(user) ||
      grants.length === 0
    ) {
      if (token !== undefined) clearSessionCookie(res);
      if (req.method === "GET") res.redirect(303, "/login");
      else res.status(403).send(errorPage("Log in again", "Your session has ended."));
      return;
    }
    const memberships = await loadMemberships(deps.db);
    contexts.set(req, {
      user,
      grants,
      token,
      csrf: session.csrf_token,
      memberships,
      groupsOf: groupsOfFn(memberships),
    });
    next();
  };
}

function refuseChange(res: AdminResponse): false {
  res.status(403).send(errorPage("Refused", "That form did not come from this console."));
  return false;
}

/**
 * Whether a logged-in admin's change may go ahead: it comes from the console's own origin (a page
 * on another site cannot post here, even with the cookie) and carries the session's CSRF token.
 * Answers 403 itself when not.
 */
export function allowChange(
  req: AdminRequest,
  res: AdminResponse,
  deps: AdminAppDependencies,
  context: AdminContext,
): boolean {
  if (!allowChangeBeforeLogin(req, res, deps)) return false;
  const body: unknown = req.body;
  const csrf = typeof body === "object" && body !== null ? Reflect.get(body, "_csrf") : undefined;
  return csrf === context.csrf || refuseChange(res);
}

/**
 * Whether a change posted without a session may go ahead: only logging in and the setup links,
 * which have no session for a CSRF token to belong to. It must come from the console's own origin.
 * A browser always sends `Origin` on a form post, and one from another site carries that site's,
 * so a page elsewhere cannot log a visitor into an account of its choosing (login CSRF). A request
 * with no `Origin` is refused. A setup link is also guarded by the secret token in its address.
 * Answers 403 itself when not.
 */
export function allowChangeBeforeLogin(
  req: AdminRequest,
  res: AdminResponse,
  deps: AdminAppDependencies,
): boolean {
  return req.headers.origin === new URL(deps.publicUrl).origin || refuseChange(res);
}

/** The hidden field that carries the CSRF token in a form. */
export function csrfField(context: AdminContext): SafeHtml {
  return html`<input type="hidden" name="_csrf" value="${context.csrf}" />`;
}

/** A form's fields checked against `companion`, or `undefined` after answering 400. */
export function readForm<C extends AnyCompanion>(
  req: AdminRequest,
  res: AdminResponse,
  companion: C,
): C["type"]["infer"] | undefined {
  const form = validate(companion, req.body);
  if (isInvalid(form)) {
    res.status(400).send(errorPage("That form was not filled in right", form.errors.summary));
    return undefined;
  }
  return form;
}

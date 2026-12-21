import { getRequestListener } from "@hono/node-server";
import type { RequestListener } from "node:http";
import type { AiJobControl } from "../jobs/aiJobControl.ts";
import type { BookUserDirectory } from "../bookUsers/bookUserDirectory.ts";
import request from "supertest";
import { hashPassword } from "../crypto/password.ts";
import { SecretBox } from "../crypto/secretBox.ts";
import { totpCode } from "../crypto/totp.ts";
import { parseGrant } from "../permissions/grant.ts";
import { addGroupMember } from "../serverUsers/groups.ts";
import {
  addGrant,
  insertServerUser,
  type ServerUser,
} from "../serverUsers/serverUserRepository.ts";
import type { GroupId } from "../types/ids.ts";
import { type AdminAppDependencies } from "../web/adminRequest.ts";
import { createAdminApp } from "../web/createAdminApp.ts";
import { SESSION_COOKIE } from "../web/sessions.ts";
import { migratedTestDb, type TestDb } from "./testDb.ts";

/** A console app as the Node request listener `supertest` takes, as the server would serve it. */
export function consoleListener(app: ReturnType<typeof createAdminApp>): RequestListener {
  return getRequestListener(app.fetch, { overrideGlobalObjects: false });
}

export const CONSOLE_URL = "http://admin.test";
export const TEST_PASSWORD = "correct horse battery";
/** Cheap argon2id settings, so the tests do not take seconds. */
export const CHEAP_PASSWORDS = { m: 64, t: 1, p: 1 };
const SECRET = "JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP";

/** A logged-in console session: requests carry its cookie, and posts its origin and CSRF token. */
export type ConsoleSession = {
  get(path: string): request.Test;
  /** Posts a form, adding the session's CSRF token unless the form names `_csrf` itself. */
  post(path: string, form?: Record<string, string>): request.Test;
  /** Posts a form to another console app on the same database, such as one over a stale view. */
  postTo(app: RequestListener, path: string, form?: Record<string, string>): request.Test;
  cookie: string;
};

export type ConsoleKit = TestDb & {
  app: RequestListener;
  deps: AdminAppDependencies;
  box: SecretBox;
  /** Moves the clock on, so the next TOTP code is a fresh step. */
  advance(ms: number): void;
  now(): number;
  /** A server user with a password, a confirmed TOTP secret and these grants. */
  makeAdmin(
    username: string,
    grants: readonly string[],
    options?: { bootstrap?: boolean; groups?: readonly GroupId[] },
  ): Promise<ServerUser>;
  /** The code the test secret gives now. */
  code(): string;
  login(username: string): Promise<ConsoleSession>;
};

/** The `_csrf` value of the first form on a page. */
export function csrfOf(page: string): string {
  const match = /name="_csrf" value="([^"]+)"/.exec(page);
  if (match?.[1] === undefined) throw new Error("The page has no CSRF field");
  return match[1];
}

export async function consoleKit(
  options: {
    directory?: BookUserDirectory;
    jobControl?: AiJobControl;
    /** Opens the database, migrated: PGlite in memory unless a test picks the `pg` adapter. */
    open?: () => Promise<TestDb>;
  } = {},
): Promise<ConsoleKit> {
  const test = await (options.open ?? migratedTestDb)();
  const box = SecretBox.generate();
  let clock = 1_765_000_000_000;
  const deps: AdminAppDependencies = {
    db: test.db,
    box,
    publicUrl: CONSOLE_URL,
    now: () => clock,
    passwordParams: CHEAP_PASSWORDS,
    ...options,
  };
  const app = consoleListener(createAdminApp(deps));
  const passwordHash = await hashPassword(TEST_PASSWORD, CHEAP_PASSWORDS);

  const kit: ConsoleKit = {
    ...test,
    app,
    deps,
    box,
    advance: (ms) => {
      clock += ms;
    },
    now: () => clock,
    code: () => totpCode(SECRET, clock),
    async makeAdmin(username, grants, options = {}) {
      const user = await insertServerUser(
        test.db,
        {
          username,
          password_hash: passwordHash,
          totp_secret_enc: box.seal(SECRET),
          totp_confirmed_at: clock,
          is_bootstrap: options.bootstrap ?? false,
        },
        clock,
      );
      for (const text of grants) {
        const grant = parseGrant(text);
        if (grant === undefined) throw new Error(`${text} is not a grant`);
        await addGrant(test.db, user.id, grant, undefined, clock);
      }
      for (const group of options.groups ?? []) {
        await addGroupMember(test.db, group, user.id, undefined, clock);
      }
      return user;
    },
    async login(username) {
      const response = await request(app)
        .post("/login")
        .set("Origin", CONSOLE_URL)
        .type("form")
        .send({ username, password: TEST_PASSWORD, code: kit.code() });
      // Each code works once: the next login needs the next step
      kit.advance(30_000);
      if (response.status !== 303) {
        throw new Error(`Logging in as ${username} answered ${response.status}`);
      }
      const cookie = [response.headers["set-cookie"]]
        .flat()
        .find((header) => typeof header === "string" && header.startsWith(`${SESSION_COOKIE}=`))
        ?.split(";")[0];
      if (cookie === undefined) throw new Error("Logging in set no session cookie");
      const csrf = csrfOf((await request(app).get("/").set("Cookie", cookie)).text);
      const postTo = (to: RequestListener, path: string, form: Record<string, string> = {}) =>
        request(to)
          .post(path)
          .set("Cookie", cookie)
          .set("Origin", CONSOLE_URL)
          .type("form")
          .send({ _csrf: csrf, ...form });
      return {
        cookie,
        get: (path) => request(app).get(path).set("Cookie", cookie),
        post: (path, form = {}) => postTo(app, path, form),
        postTo,
      };
    },
  };
  return kit;
}

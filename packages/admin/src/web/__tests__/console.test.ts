import { Companion, fixedId } from "@recipe-book/shared";
import { type } from "arktype";
import request from "supertest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { totpCode } from "../../crypto/totp.ts";
import { readRows } from "../../db/rows.ts";
import {
  findServerUserByUsername,
  groupIdsOf,
  insertServerUser,
  listGrants,
} from "../../serverUsers/serverUserRepository.ts";
import {
  CONSOLE_URL,
  consoleKit,
  consoleListener,
  csrfOf,
  TEST_PASSWORD,
  type ConsoleKit,
} from "../../testing/consoleKit.ts";
import { staleView } from "../../testing/staleView.ts";
import { GroupId, type ServerUserId } from "../../types/ids.ts";
import { createAdminApp } from "../createAdminApp.ts";

const FAMILY = fixedId(GroupId, "family");
const Action = Companion("Action", type({ action: "string" }));

describe("the admin console", () => {
  let kit: ConsoleKit;

  beforeEach(async () => {
    kit = await consoleKit();
    await kit.db.query("INSERT INTO groups (id, name, created_at) VALUES ($1, 'Family', 1)", [
      FAMILY,
    ]);
  });

  afterEach(() => kit.dispose());

  async function idOf(username: string): Promise<ServerUserId> {
    const user = await findServerUserByUsername(kit.db, username);
    if (user === undefined) throw new Error(`There is no server user ${username}`);
    return user.id;
  }

  async function actions(): Promise<string[]> {
    const result = await kit.db.query("SELECT action FROM audit_log ORDER BY id");
    return readRows(Action, result.rows).map((row) => row.action);
  }

  function postLogin(form: Record<string, string>, origin: string | null = CONSOLE_URL) {
    const post = request(kit.app).post("/login").type("form");
    return (origin === null ? post : post.set("Origin", origin)).send(form);
  }

  describe("logging in", () => {
    it("logs in with a username, password and code, and shows who is logged in", async () => {
      await kit.makeAdmin("root", ["owner/*"], { bootstrap: true });

      const session = await kit.login("root");
      const overview = await session.get("/").expect(200);

      expect(overview.text).toContain("Logged in as root.");
      expect(overview.text).toContain("bootstrap admin");
      expect(overview.text).toContain("owner/*");
      expect(await actions()).toEqual(["console_login"]);
    });

    it("sets a cookie scripts and other sites never get", async () => {
      await kit.makeAdmin("root", ["owner/*"]);

      const response = await postLogin({
        username: "root",
        password: TEST_PASSWORD,
        code: kit.code(),
      }).expect(303);

      expect(String(response.headers["set-cookie"])).toMatch(
        /chefe_admin=.*HttpOnly.*Secure.*SameSite=Strict/,
      );
    });

    it("gives the same answer for a wrong password, a wrong code and an unknown user", async () => {
      await kit.makeAdmin("root", ["owner/*"]);
      const wrongCode = kit.code() === "000000" ? "111111" : "000000";

      for (const form of [
        { username: "root", password: "not the password", code: kit.code() },
        { username: "root", password: TEST_PASSWORD, code: wrongCode },
        { username: "nobody", password: TEST_PASSWORD, code: kit.code() },
      ]) {
        const response = await postLogin(form).expect(401);
        expect(response.text).toContain("Those details are not right.");
      }
    });

    it("refuses a server user with no grant, or no password and authenticator", async () => {
      await kit.makeAdmin("plain", []);
      await kit.db.query(
        "INSERT INTO server_users (id, username, created_at) VALUES ('nocredential', 'licensed', 1)",
      );

      await postLogin({ username: "plain", password: TEST_PASSWORD, code: kit.code() }).expect(401);
      await postLogin({ username: "licensed", password: "", code: kit.code() }).expect(401);
    });

    it("accepts each code once", async () => {
      await kit.makeAdmin("root", ["owner/*"]);
      const form = { username: "root", password: TEST_PASSWORD, code: kit.code() };

      await postLogin(form).expect(303);
      await postLogin(form).expect(401);
    });

    it("locks a username out after five failures, even with the right details", async () => {
      await kit.makeAdmin("root", ["owner/*"]);

      for (let i = 0; i < 5; i++) {
        await postLogin({ username: "root", password: "wrong", code: kit.code() }).expect(401);
      }

      await postLogin({ username: "root", password: TEST_PASSWORD, code: kit.code() }).expect(429);
      kit.advance(15 * 60 * 1000);
      await postLogin({ username: "root", password: TEST_PASSWORD, code: kit.code() }).expect(303);
    });

    it("locks an address out after twenty failures, telling admins apart behind a trusted proxy", async () => {
      await kit.makeAdmin("root", ["owner/*"]);
      const failFrom = (address: string, username: string) =>
        request(kit.app)
          .post("/login")
          .set("Origin", CONSOLE_URL)
          .set("X-Forwarded-For", address)
          .type("form")
          .send({ username, password: "wrong", code: "000000" });

      // Supertest connects from 127.0.0.1, a proxy the console trusts by default
      for (let i = 0; i < 20; i++) await failFrom("203.0.113.7", `guess${i}`).expect(401);

      await failFrom("203.0.113.7", "root").expect(429);
      await failFrom("198.51.100.2", "root").expect(401);
    });

    it("counts every visitor behind a proxy it does not trust as the proxy", async () => {
      const app = consoleListener(createAdminApp({ ...kit.deps, trustProxy: "10.0.0.0/8" }));
      const failFrom = (address: string, username: string) =>
        request(app)
          .post("/login")
          .set("Origin", CONSOLE_URL)
          .set("X-Forwarded-For", address)
          .type("form")
          .send({ username, password: "wrong", code: "000000" });

      for (let i = 0; i < 20; i++) await failFrom(`203.0.113.${i}`, `guess${i}`).expect(401);

      await failFrom("198.51.100.2", "root").expect(429);
    });

    it("refuses a login posted from another site", async () => {
      await kit.makeAdmin("root", ["owner/*"]);
      const form = { username: "root", password: TEST_PASSWORD, code: kit.code() };

      await postLogin(form, "https://evil.example").expect(403);
      await postLogin(form, null).expect(403);
    });

    it("sends a visitor with no session to the login page", async () => {
      await request(kit.app).get("/admins").expect(303).expect("Location", "/login");
      await request(kit.app).get("/").set("Cookie", "chefe_admin=forged").expect(303);
      await request(kit.app)
        .get("/")
        .set("Cookie", "chefe_admin=%ZZ")
        .expect(303)
        .expect("Location", "/login");
      await request(kit.app).post("/logout").set("Cookie", "chefe_admin=%E0%A4%A").expect(403);
    });

    it("ends the session on logout", async () => {
      await kit.makeAdmin("root", ["owner/*"]);
      const session = await kit.login("root");

      await session.post("/logout").expect(303).expect("Location", "/login");

      await session.get("/").expect(303);
    });

    it("ends a session when its holder loses their last grant", async () => {
      await kit.makeAdmin("root", ["owner/*"]);
      await kit.makeAdmin("alice", ["monitor/*"]);
      const root = await kit.login("root");
      const alice = await kit.login("alice");
      const [grant] = await listGrants(kit.db, await idOf("alice"));

      await root.post(`/admins/grants/${grant?.id}/revoke`).expect(303);

      await alice.get("/").expect(303);
    });
  });

  describe("changes", () => {
    it("refuses a change without the session's CSRF token, or from another origin", async () => {
      await kit.makeAdmin("root", ["owner/*"]);
      const session = await kit.login("root");

      await session
        .post("/admins/grants", { _csrf: "wrong", username: "bob", grant: "monitor/*" })
        .expect(403);
      await request(kit.app)
        .post("/admins/grants")
        .set("Cookie", session.cookie)
        .set("Origin", "https://evil.example")
        .type("form")
        .send({
          _csrf: csrfOf((await session.get("/").expect(200)).text),
          username: "bob",
          grant: "monitor/*",
        })
        .expect(403);

      expect(await findServerUserByUsername(kit.db, "bob")).toBeUndefined();
    });
  });

  describe("admins", () => {
    it("makes a new admin with a setup link, which sets their password and authenticator once", async () => {
      await kit.makeAdmin("root", ["owner/*"]);
      const session = await kit.login("root");

      const made = await session
        .post("/admins/grants", { username: "Bob", grant: "monitor/*" })
        .expect(200);
      const link = /http:\/\/admin\.test\/setup\/([A-Za-z0-9_-]+)/.exec(made.text);
      if (link?.[1] === undefined) throw new Error("No setup link on the page");
      const token = link[1];

      const setup = await request(kit.app).get(`/setup/${token}`).expect(200);
      const secret = /enter this key by hand: <span class="admin-code">([A-Z2-7]+)</.exec(
        setup.text,
      )?.[1];
      const sealed = /name="sealed_secret" value="([^"]+)"/.exec(setup.text)?.[1];
      if (secret === undefined || sealed === undefined)
        throw new Error("The setup page has no secret");
      expect(setup.text).toContain("<svg");

      const form = {
        password: "bobs long password",
        password_again: "bobs long password",
        code: totpCode(secret, kit.now()),
        sealed_secret: sealed,
      };
      await request(kit.app)
        .post(`/setup/${token}`)
        .set("Origin", "https://evil.example")
        .type("form")
        .send(form)
        .expect(403);
      await request(kit.app).post(`/setup/${token}`).type("form").send(form).expect(403);
      await request(kit.app)
        .post(`/setup/${token}`)
        .set("Origin", CONSOLE_URL)
        .type("form")
        .send(form)
        .expect(303)
        .expect("Location", "/login?setup=done");
      await request(kit.app)
        .post(`/setup/${token}`)
        .set("Origin", CONSOLE_URL)
        .type("form")
        .send(form)
        .expect(404);

      kit.advance(30_000);
      await postLogin({
        username: "bob",
        password: "bobs long password",
        code: totpCode(secret, kit.now()),
      }).expect(303);
      expect(await actions()).toEqual([
        "console_login",
        "admin_created",
        "setup_completed",
        "console_login",
      ]);
    });

    it("asks again on the setup page when the passwords differ or the code is wrong", async () => {
      await kit.makeAdmin("root", ["owner/*"]);
      const session = await kit.login("root");
      const made = await session.post("/admins/grants", { username: "bob", grant: "monitor/*" });
      const token = /\/setup\/([A-Za-z0-9_-]+)/.exec(made.text)?.[1] ?? "";
      const setup = await request(kit.app).get(`/setup/${token}`);
      const sealed = /name="sealed_secret" value="([^"]+)"/.exec(setup.text)?.[1] ?? "";
      const post = (form: Record<string, string>) =>
        request(kit.app)
          .post(`/setup/${token}`)
          .set("Origin", CONSOLE_URL)
          .type("form")
          .send({ sealed_secret: sealed, code: "000000", ...form });

      expect(
        (
          await post({
            password: "bobs long password",
            password_again: "other long password",
          }).expect(400)
        ).text,
      ).toContain("The passwords do not match.");
      expect(
        (
          await post({
            password: "bobs long password",
            password_again: "bobs long password",
            code: "12",
          }).expect(400)
        ).text,
      ).toContain("That code is not right.");
    });

    it("answers that a username is taken when someone made it after the page looked", async () => {
      await kit.makeAdmin("root", ["owner/*"]);
      const session = await kit.login("root");
      await insertServerUser(kit.db, { username: "bob" }, kit.now());
      const stale = consoleListener(
        createAdminApp({
          ...kit.deps,
          db: staleView(kit.db, /FROM server_users WHERE username/),
        }),
      );

      const answer = await session
        .postTo(stale, "/admins/grants", { username: "bob", grant: "monitor/*" })
        .expect(409);

      expect(answer.text).toContain("Someone else just made a server user named bob.");
      expect(await actions()).toEqual(["console_login"]);
    });

    it("lets an owner of a group make admins only within it", async () => {
      await kit.makeAdmin("carol", ["owner/group:------family"], { groups: [FAMILY] });
      await kit.makeAdmin("outsider", ["monitor/server_user:------nobody"]);
      const session = await kit.login("carol");

      await session
        .post("/admins/grants", { username: "dave", grant: "manager/group:------family" })
        .expect(200);
      expect(await groupIdsOf(kit.db, await idOf("dave"))).toEqual([FAMILY]);

      await session.post("/admins/grants", { username: "erin", grant: "owner/*" }).expect(403);
      await session
        .post("/admins/grants", { username: "outsider", grant: "monitor/group:------family" })
        .expect(403);
      expect(await findServerUserByUsername(kit.db, "erin")).toBeUndefined();
    });

    it("does not let a manager give roles", async () => {
      await kit.makeAdmin("mia", ["manager/*"]);
      const session = await kit.login("mia");

      const page = await session.get("/admins").expect(200);
      expect(page.text).not.toContain("Give a role");
      await session.post("/admins/grants", { username: "bob", grant: "monitor/*" }).expect(403);
    });

    it("lists admins with their roles, and never offers to change the bootstrap admin", async () => {
      await kit.makeAdmin("root", ["owner/*"], { bootstrap: true });
      await kit.makeAdmin("olivia", ["owner/*"]);
      const session = await kit.login("olivia");
      const rootId = await idOf("root");
      const [rootGrant] = await listGrants(kit.db, rootId);

      const page = await session.get("/admins").expect(200);

      expect(page.text).toContain("root");
      expect(page.text).toContain("Take owner/* from olivia");
      expect(page.text).not.toContain("Take owner/* from root");
      await session.post(`/admins/grants/${rootGrant?.id}/revoke`).expect(403);
      expect(await listGrants(kit.db, rootId)).toHaveLength(1);
    });
  });

  describe("the audit log", () => {
    it("is shown to a role over everything, and not to a group's owner", async () => {
      await kit.makeAdmin("root", ["monitor/*"]);
      await kit.makeAdmin("carol", ["owner/group:------family"], { groups: [FAMILY] });

      const root = await kit.login("root");
      const carol = await kit.login("carol");

      expect((await root.get("/audit").expect(200)).text).toContain("console_login");
      await carol.get("/audit").expect(403);
    });
  });

  it("serves its stylesheet and strict security headers", async () => {
    const page = await request(kit.app).get("/login").expect(200);

    expect(page.headers["content-security-policy"]).toContain("default-src 'none'");
    expect(page.headers["referrer-policy"]).toBe("same-origin");
    await request(kit.app)
      .get("/assets/admin.css")
      .expect(200)
      .expect("Content-Type", /text\/css/);
    await request(kit.app).get("/healthz").expect(200, { ok: true });
    await request(kit.app).get("/nowhere").expect(303).expect("Location", "/login");
    await kit.makeAdmin("root", ["monitor/*"]);
    await (await kit.login("root")).get("/nowhere").expect(404);
  });

  it("asks for its stylesheet again each time, answering 304 while it is unchanged", async () => {
    const first = await request(kit.app).get("/assets/admin.css").expect(200);
    expect(first.headers["cache-control"]).toBe("no-cache");
    expect(first.headers["x-content-type-options"]).toBe("nosniff");
    const tag = first.headers["etag"];
    expect(tag).toBeTruthy();
    await request(kit.app)
      .get("/assets/admin.css")
      .set("If-None-Match", tag ?? "")
      .expect(304);
  });

  it("never lets a page or an error be stored, and says so in every answer", async () => {
    await kit.makeAdmin("root", ["monitor/*"]);
    const session = await kit.login("root");
    for (const answer of [
      await request(kit.app).get("/login"),
      await request(kit.app).get("/healthz"),
      await session.get("/nowhere"),
      await session.get("/"),
    ]) {
      expect(answer.headers["cache-control"]).toBe("no-store");
      expect(answer.headers["content-security-policy"]).toContain("frame-ancestors 'none'");
    }
  });

  it("answers 500 with a plain page, and keeps the detail to the log", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      const broken = consoleListener(
        createAdminApp({
          ...kit.deps,
          db: {
            ...kit.deps.db,
            query: () => Promise.reject(new Error("connection string leaked: postgres://u:p@h/d")),
          },
        }),
      );
      const answer = await request(broken).get("/healthz").expect(500);
      expect(answer.text).toContain("Something went wrong");
      expect(answer.text).not.toContain("postgres://");
      expect(answer.headers["cache-control"]).toBe("no-store");
      expect(log).toHaveBeenCalled();
    } finally {
      log.mockRestore();
    }
  });
});

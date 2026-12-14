import { PassThrough } from "node:stream";
import { Companion } from "@recipe-book/shared";
import { type } from "arktype";
import request from "supertest";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { verifyPassword } from "../../crypto/password.ts";
import { SecretBox } from "../../crypto/secretBox.ts";
import { totpCode } from "../../crypto/totp.ts";
import type { Db, Queryable } from "../../db/db.ts";
import { readRows } from "../../db/rows.ts";
import {
  getBootstrapAdmin,
  insertServerUser,
  listGrants,
} from "../../serverUsers/serverUserRepository.ts";
import { scriptedPrompter } from "../../testing/scriptedPrompter.ts";
import { migratedTestDb, type TestDb } from "../../testing/testDb.ts";
import { createAdminApp } from "../../web/createAdminApp.ts";
import {
  BootstrapError,
  createBootstrapAdmin,
  resetBootstrapAdmin,
  type BootstrapDeps,
} from "../bootstrapAdmin.ts";
import { adminIssuer, ensureBootstrapAdmin } from "../ensureBootstrapAdmin.ts";
import { terminalPrompter } from "../prompter.ts";
import { runBootstrapResetWizard, runBootstrapWizard } from "../wizard.ts";

const NOW = 1_765_000_000_000;
const SECRET = "JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP";
const CODE = totpCode(SECRET, NOW);
const WRONG_CODE = CODE === "000000" ? "111111" : "000000";
const PASSWORD = "correct horse battery";
/** Cheap argon2id settings, so the tests do not take seconds. */
const CHEAP = { m: 64, t: 1, p: 1 };

const AuditRow = Companion("AuditRow", type({ action: "string", target_id: "string" }));

/**
 * The database as a server that started at the same moment as another sees it: queries matching
 * `hide` find nothing, as if they ran before the other server's commit. `sql` records every
 * statement, in order.
 */
function staleView(db: Db, hide: RegExp): Db & { sql: string[] } {
  const sql: string[] = [];
  const stale = (q: Queryable): Queryable => ({
    query: async (text, params) => {
      sql.push(text);
      return hide.test(text) ? { rows: [], affected: 0 } : q.query(text, params);
    },
    exec: (text) => q.exec(text),
  });
  return {
    ...stale(db),
    sql,
    transaction: (work) => db.transaction((tx) => work(stale(tx))),
    close: () => db.close(),
  };
}

describe("the bootstrap admin", () => {
  let test: TestDb;
  let deps: BootstrapDeps;
  let box: SecretBox;

  beforeEach(async () => {
    test = await migratedTestDb();
    box = SecretBox.generate();
    deps = { db: test.db, box, now: () => NOW, passwordParams: CHEAP };
  });

  afterEach(() => test.dispose());

  async function audit() {
    const result = await test.db.query("SELECT action, target_id FROM audit_log ORDER BY id");
    return readRows(AuditRow, result.rows);
  }

  describe("createBootstrapAdmin", () => {
    it("creates an owner of everything with a password and a sealed TOTP secret", async () => {
      const admin = await createBootstrapAdmin(deps, {
        username: "Root",
        password: PASSWORD,
        totp_secret: SECRET,
        totp_code: CODE,
      });

      expect(admin).toMatchObject({ username: "root", is_bootstrap: true, totp_confirmed_at: NOW });
      expect(admin.totp_secret_enc).not.toContain(SECRET);
      expect(box.open(admin.totp_secret_enc ?? "")).toBe(SECRET);
      await expect(verifyPassword(PASSWORD, admin.password_hash ?? "")).resolves.toBe(true);
      expect(await listGrants(test.db, admin.id)).toMatchObject([
        { role: "owner", scope: { kind: "global" } },
      ]);
      expect(await audit()).toEqual([{ action: "bootstrap_created", target_id: admin.id }]);
    });

    it("refuses a wrong code and writes nothing", async () => {
      await expect(
        createBootstrapAdmin(deps, {
          username: "root",
          password: PASSWORD,
          totp_secret: SECRET,
          totp_code: WRONG_CODE,
        }),
      ).rejects.toMatchObject({ reason: "wrong_code" });

      expect(await getBootstrapAdmin(test.db)).toBeUndefined();
    });

    it("refuses a second bootstrap admin", async () => {
      const credentials = { password: PASSWORD, totp_secret: SECRET, totp_code: CODE };
      await createBootstrapAdmin(deps, { ...credentials, username: "root" });

      await expect(
        createBootstrapAdmin(deps, { ...credentials, username: "other" }),
      ).rejects.toThrow("already has a bootstrap admin");
    });

    it("waits for any other server creating one, under a lock taken before its checks", async () => {
      const db = staleView(test.db, /^$/);
      const credentials = { password: PASSWORD, totp_secret: SECRET, totp_code: CODE };

      await createBootstrapAdmin({ ...deps, db }, { ...credentials, username: "root" });

      expect(db.sql[0]).toMatch(/pg_advisory_xact_lock/);
    });

    it("refuses, rather than failing, when another server made one after its check", async () => {
      const credentials = { password: PASSWORD, totp_secret: SECRET, totp_code: CODE };
      await createBootstrapAdmin(deps, { ...credentials, username: "first" });
      const db = staleView(test.db, /WHERE is_bootstrap/);

      const refusal = createBootstrapAdmin({ ...deps, db }, { ...credentials, username: "second" });

      await expect(refusal).rejects.toThrow(BootstrapError);
      await expect(refusal).rejects.toMatchObject({
        reason: "exists",
        message: "This server already has a bootstrap admin.",
      });
      expect((await getBootstrapAdmin(test.db))?.username).toBe("first");
    });

    it("refuses, rather than failing, when the username was taken after its check", async () => {
      await insertServerUser(test.db, { username: "alice" }, NOW);
      const db = staleView(test.db, /WHERE username/);
      const credentials = { password: PASSWORD, totp_secret: SECRET, totp_code: CODE };

      await expect(
        createBootstrapAdmin({ ...deps, db }, { ...credentials, username: "alice" }),
      ).rejects.toMatchObject({ reason: "refused", message: "The username alice is taken." });
      expect(await getBootstrapAdmin(test.db)).toBeUndefined();
    });

    it("refuses a taken username, a bad username and a short password", async () => {
      await insertServerUser(test.db, { username: "alice" }, NOW);
      const credentials = { password: PASSWORD, totp_secret: SECRET, totp_code: CODE };

      await expect(
        createBootstrapAdmin(deps, { ...credentials, username: "alice" }),
      ).rejects.toThrow("taken");
      await expect(createBootstrapAdmin(deps, { ...credentials, username: "a" })).rejects.toThrow(
        "username",
      );
      await expect(
        createBootstrapAdmin(deps, { ...credentials, username: "root", password: "short" }),
      ).rejects.toThrow("at least 12");
    });
  });

  describe("resetBootstrapAdmin", () => {
    it("replaces the password and secret and ends console sessions", async () => {
      const admin = await createBootstrapAdmin(deps, {
        username: "root",
        password: PASSWORD,
        totp_secret: SECRET,
        totp_code: CODE,
      });
      await test.db.query(
        "INSERT INTO admin_sessions (token_hash, server_user_id, csrf_token, created_at, expires_at) VALUES ('t', $1, 'c', $2, $3)",
        [admin.id, NOW, NOW + 1000],
      );
      const later = NOW + 60_000;
      const newSecret = "KRSXG5CTMVRXEZLUKRSXG5CTMVRXEZLU";

      await resetBootstrapAdmin(
        { ...deps, now: () => later },
        {
          password: "a new long password",
          totp_secret: newSecret,
          totp_code: totpCode(newSecret, later),
        },
      );
      const reset = await getBootstrapAdmin(test.db);

      await expect(verifyPassword("a new long password", reset?.password_hash ?? "")).resolves.toBe(
        true,
      );
      expect(box.open(reset?.totp_secret_enc ?? "")).toBe(newSecret);
      expect((await test.db.query("SELECT * FROM admin_sessions")).rows).toEqual([]);
      expect((await audit()).map((entry) => entry.action)).toEqual([
        "bootstrap_created",
        "bootstrap_reset",
      ]);
    });

    it("refuses when there is no bootstrap admin", async () => {
      await expect(
        resetBootstrapAdmin(deps, { password: PASSWORD, totp_secret: SECRET, totp_code: CODE }),
      ).rejects.toThrow("no bootstrap admin");
    });
  });

  describe("the wizard", () => {
    const wizardDeps = (answers: string[]) => {
      const prompter = scriptedPrompter(answers);
      return {
        prompter,
        deps: {
          ...deps,
          prompter,
          issuer: "Recipe Book admin (test)",
          generateSecret: () => SECRET,
          renderQr: async (text: string) => `[QR ${text}]`,
        },
      };
    };

    it("asks again after each wrong answer, then creates the bootstrap admin", async () => {
      const { prompter, deps: wizard } = wizardDeps([
        "x", // too short a username
        "root",
        "short", // too short a password
        PASSWORD,
        "something else", // does not match
        PASSWORD,
        PASSWORD,
        WRONG_CODE,
        CODE,
      ]);

      const admin = await runBootstrapWizard(wizard);

      expect(admin.username).toBe("root");
      expect(prompter.asked.filter((q) => q.hidden).map((q) => q.question)).toEqual([
        "Password: ",
        "Password: ",
        "Password again: ",
        "Password: ",
        "Password again: ",
      ]);
      expect(prompter.said).toContain("The passwords do not match.");
      expect(prompter.said).toContain(`Or enter this key by hand: ${SECRET}`);
      expect(prompter.said.some((text) => text.startsWith("[QR otpauth://totp/"))).toBe(true);
      expect(prompter.said).toContain(
        "That code is not right. Check the authenticator app's clock.",
      );
    });

    it("gives up after five wrong codes without creating anything", async () => {
      const { deps: wizard } = wizardDeps([
        "root",
        PASSWORD,
        PASSWORD,
        ...Array<string>(5).fill(WRONG_CODE),
      ]);

      await expect(runBootstrapWizard(wizard)).rejects.toThrow("Too many tries");
      expect(await getBootstrapAdmin(test.db)).toBeUndefined();
    });

    it("refuses to run twice, and resets instead", async () => {
      await runBootstrapWizard(wizardDeps(["root", PASSWORD, PASSWORD, CODE]).deps);

      await expect(
        runBootstrapWizard(wizardDeps(["other", PASSWORD, PASSWORD, CODE]).deps),
      ).rejects.toThrow("admin:reset-bootstrap");
      const reset = await runBootstrapResetWizard(
        wizardDeps(["another long password", "another long password", CODE]).deps,
      );
      await expect(
        verifyPassword("another long password", reset.password_hash ?? ""),
      ).resolves.toBe(true);
    });
  });

  describe("ensureBootstrapAdmin", () => {
    it("keeps the console closed without a terminal, and says how to open it", async () => {
      const logged: string[] = [];

      const open = await ensureBootstrapAdmin({
        ...deps,
        issuer: "test",
        interactive: false,
        prompter: () => {
          throw new Error("must not prompt");
        },
        log: (message) => logged.push(message),
      });

      expect(open).toBe(false);
      expect(logged.join()).toContain("npm run admin:setup");
    });

    it("runs the wizard at a terminal, and closes the prompter after", async () => {
      const prompter = scriptedPrompter(["root", PASSWORD, PASSWORD, CODE]);

      const open = await ensureBootstrapAdmin({
        ...deps,
        issuer: "test",
        interactive: true,
        prompter: () => prompter,
        generateSecret: () => SECRET,
        renderQr: async () => "[QR]",
      });

      expect(open).toBe(true);
      expect(prompter.closed).toBe(true);
      expect((await getBootstrapAdmin(test.db))?.username).toBe("root");
    });

    it("opens the console when another server finished its wizard first", async () => {
      await insertServerUser(test.db, { username: "first", is_bootstrap: true }, NOW);
      const logged: string[] = [];
      const prompter = scriptedPrompter(["root", PASSWORD, PASSWORD, CODE]);

      const open = await ensureBootstrapAdmin({
        ...deps,
        db: staleView(test.db, /WHERE is_bootstrap/),
        issuer: "test",
        interactive: true,
        prompter: () => prompter,
        generateSecret: () => SECRET,
        renderQr: async () => "[QR]",
        log: (message) => logged.push(message),
      });

      expect(open).toBe(true);
      expect(prompter.closed).toBe(true);
      expect(logged.join()).toContain("Another server made the bootstrap admin first");
      expect((await getBootstrapAdmin(test.db))?.username).toBe("first");
    });

    it("opens the console straight away once there is a bootstrap admin", async () => {
      await insertServerUser(test.db, { username: "root", is_bootstrap: true }, NOW);

      await expect(
        ensureBootstrapAdmin({
          ...deps,
          issuer: "test",
          interactive: false,
          prompter: () => {
            throw new Error("must not prompt");
          },
        }),
      ).resolves.toBe(true);
    });
  });

  it("names the server in authenticator apps by its admin host", () => {
    expect(adminIssuer("https://admin.chef.example")).toBe(
      "Recipe Book admin (admin.chef.example)",
    );
  });

  it("answers the admin app's health check", async () => {
    await request(createAdminApp({ db: test.db }))
      .get("/healthz")
      .expect(200, { ok: true });
  });
});

describe("terminalPrompter", () => {
  it("echoes a question's answer, but never a hidden one", async () => {
    const input = new PassThrough();
    const output = new PassThrough();
    let shown = "";
    output.on("data", (chunk: Buffer) => (shown += chunk.toString()));
    const prompter = terminalPrompter(input, output, true);

    const name = prompter.ask("Username: ");
    input.write("root\r");
    expect(await name).toBe("root");

    const secret = prompter.ask("Password: ", { hidden: true });
    input.write("hunter2hunter2\r");
    expect(await secret).toBe("hunter2hunter2");
    prompter.close();

    expect(shown).toContain("Username: ");
    expect(shown).toContain("Password: ");
    expect(shown).not.toContain("hunter2");
  });

  it("keeps piped answers that arrive before their questions", async () => {
    const input = new PassThrough();
    const prompter = terminalPrompter(input, new PassThrough(), false);
    input.end("root\nsecret\n");

    expect(await prompter.ask("Username: ")).toBe("root");
    expect(await prompter.ask("Password: ", { hidden: true })).toBe("secret");
    await expect(prompter.ask("Code: ")).rejects.toThrow("input ended");
    prompter.close();
  });
});

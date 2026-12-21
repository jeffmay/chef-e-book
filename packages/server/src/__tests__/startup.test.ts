import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { insertServerUser, migrate, openDb } from "@recipe-book/admin";
import { describe, expect, it } from "vitest";

const SERVER_ROOT = fileURLToPath(new URL("../..", import.meta.url));

/**
 * Boots the server the way `npm run server` does, with plain `node`, and resolves with what it
 * printed once it has printed `until`. Vitest transpiles TypeScript itself, so only a real `node`
 * process notices syntax or imports that type stripping can't handle.
 */
function startServer(env: Readonly<Record<string, string>>, until: string): Promise<string> {
  const child = spawn(process.execPath, ["src/index.ts"], {
    cwd: SERVER_ROOT,
    env: {
      ...process.env,
      PORT: "0",
      ADMIN_PORT: "0",
      STORAGE_ENGINE: "local-memory",
      DATABASE_URL: "memory://",
      ...env,
    },
  });
  let stdout = "";
  let stderr = "";

  return new Promise<string>((resolve, reject) => {
    child.stdout.on("data", (chunk: Buffer) => {
      stdout += chunk.toString();
      if (stdout.includes(until)) resolve(stdout);
    });
    child.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString();
    });
    child.on("error", reject);
    child.on("close", (code) => reject(new Error(`Server exited with code ${code}:\n${stderr}`)));
  }).finally(() => child.kill());
}

describe("server startup", () => {
  it("starts under plain node, with the console closed until there is a bootstrap admin", async () => {
    const printed = await startServer({}, "Recipe Book sync server listening");

    expect(printed).toContain("npm run admin:setup");
    expect(printed).not.toContain("admin console listening");
  }, 20_000);

  it("exits with the reason when the admin database is newer than this build", async () => {
    const folder = await mkdtemp(join(tmpdir(), "chefe-admin-db-"));
    try {
      const db = openDb(`pglite://${folder}`);
      await migrate(db);
      await db.query("INSERT INTO schema_migrations (version, applied_at) VALUES ($1, $2)", [
        "9999_from_the_future",
        0,
      ]);
      await db.close();

      const failure = startServer(
        { DATABASE_URL: `pglite://${folder}` },
        "Recipe Book sync server listening",
      ).then(
        () => "started",
        (error: unknown) => (error instanceof Error ? error.message : String(error)),
      );

      const message = await failure;
      expect(message).toMatch(
        /^Server exited with code 1:\nCould not bring the admin database up to date: .*Run a newer build/,
      );
      expect(message).not.toMatch(/^\s+at /m);
    } finally {
      await rm(folder, { recursive: true, force: true });
    }
  }, 20_000);

  it("opens the admin console once there is a bootstrap admin", async () => {
    const folder = await mkdtemp(join(tmpdir(), "chefe-startup-"));
    try {
      const db = openDb(`pglite://${folder}`);
      await migrate(db);
      await insertServerUser(db, { username: "root", is_bootstrap: true }, Date.now());
      await db.close();

      const printed = await startServer(
        { DATABASE_URL: `pglite://${folder}` },
        "Recipe Book admin console listening",
      );

      expect(printed).toContain("Recipe Book sync server listening");
    } finally {
      await rm(folder, { recursive: true, force: true });
    }
  }, 30_000);

  it("`db:migrate` brings a database up to date and says so, with plain node", async () => {
    const run = (): Promise<{ code: number | null; out: string }> =>
      new Promise((resolve) => {
        const child = spawn(process.execPath, ["src/scripts/dbMigrate.ts"], {
          cwd: SERVER_ROOT,
          env: { ...process.env, DATABASE_URL: "memory://" },
        });
        let out = "";
        child.stdout.on("data", (chunk: Buffer) => (out += chunk.toString()));
        child.stderr.on("data", (chunk: Buffer) => (out += chunk.toString()));
        child.on("close", (code) => resolve({ code, out }));
      });
    const { code, out } = await run();
    expect(code).toBe(0);
    expect(out).toContain("Migrated: 0001_init");
  }, 20_000);

  it("`db:migrate` exits 1 with the reason alone when the database is newer than this build", async () => {
    const folder = await mkdtemp(join(tmpdir(), "chefe-admin-db-"));
    try {
      const db = openDb(`pglite://${folder}`);
      await migrate(db);
      await db.query("INSERT INTO schema_migrations (version, applied_at) VALUES ($1, $2)", [
        "9999_from_the_future",
        0,
      ]);
      await db.close();
      const result = await new Promise<{ code: number | null; err: string }>((resolve) => {
        const child = spawn(process.execPath, ["src/scripts/dbMigrate.ts"], {
          cwd: SERVER_ROOT,
          env: { ...process.env, DATABASE_URL: `pglite://${folder}` },
        });
        let err = "";
        child.stderr.on("data", (chunk: Buffer) => (err += chunk.toString()));
        child.on("close", (code) => resolve({ code, err }));
      });
      expect(result.code).toBe(1);
      expect(result.err).toMatch(/Run a newer build/);
      expect(result.err).not.toMatch(/^\s+at /m);
    } finally {
      await rm(folder, { recursive: true, force: true });
    }
  }, 20_000);
});

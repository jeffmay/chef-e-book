import { Companion } from "@recipe-book/shared";
import { type } from "arktype";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Db } from "../db.ts";
import { loadMigrations, migrate } from "../migrate.ts";
import { readRows } from "../rows.ts";
import { pgliteTestDb, pgTestDb, type TestDb } from "../../testing/testDb.ts";

const Version = Companion("Version", type({ version: "string" }));
const Name = Companion("Name", type({ name: "string" }));

async function versions(db: Db): Promise<string[]> {
  const result = await db.query("SELECT version FROM schema_migrations ORDER BY version");
  return readRows(Version, result.rows).map((row) => row.version);
}

async function tables(db: Db): Promise<string[]> {
  const result = await db.query(
    "SELECT table_name AS name FROM information_schema.tables WHERE table_schema = 'public' ORDER BY table_name",
  );
  return readRows(Name, result.rows).map((row) => row.name);
}

describe("loadMigrations", () => {
  it("lists the migration files in order", async () => {
    const files = await loadMigrations();

    expect(files[0]?.version).toBe("0001_init");
    expect(files.map((file) => file.version)).toEqual(files.map((file) => file.version).sort());
  });
});

describe.each([
  { adapter: "pglite", open: pgliteTestDb },
  { adapter: "pg", open: pgTestDb },
])("migrate ($adapter)", ({ open }) => {
  let test: TestDb;

  beforeEach(async () => {
    test = await open();
  });

  afterEach(() => test.dispose());

  it("applies every migration to a new database", async () => {
    const all = (await loadMigrations()).map((file) => file.version);

    expect(await migrate(test.db)).toEqual(all);
    expect(await versions(test.db)).toEqual(all);
    expect(await tables(test.db)).toEqual(
      expect.arrayContaining(["server_users", "grants", "groups", "ai_jobs", "audit_log"]),
    );
  });

  it("applies nothing the second time", async () => {
    await migrate(test.db);

    expect(await migrate(test.db)).toEqual([]);
  });

  it("applies each migration once when instances migrate at the same time", async () => {
    const runs = await Promise.all([migrate(test.db), migrate(test.db), migrate(test.db)]);

    expect(runs.flat()).toEqual((await loadMigrations()).map((file) => file.version));
  });
});

describe("migrate", () => {
  let test: TestDb;

  beforeEach(async () => {
    test = await pgliteTestDb();
  });

  afterEach(() => test.dispose());

  it("runs only the migrations a database lacks", async () => {
    await migrate(test.db, [{ version: "0001_a", sql: "CREATE TABLE a (id text)" }]);

    const ran = await migrate(test.db, [
      { version: "0001_a", sql: "CREATE TABLE a (id text)" },
      { version: "0002_b", sql: "CREATE TABLE b (id text)" },
    ]);

    expect(ran).toEqual(["0002_b"]);
  });

  it("rolls back every migration of a run when one fails", async () => {
    await expect(
      migrate(test.db, [
        { version: "0001_a", sql: "CREATE TABLE a (id text)" },
        { version: "0002_b", sql: "CREATE TABLE nonsense (" },
      ]),
    ).rejects.toThrow();

    expect(await tables(test.db)).not.toContain("a");
  });

  it("refuses a database a newer build migrated", async () => {
    await migrate(test.db, [{ version: "0009_future", sql: "SELECT 1" }]);

    await expect(migrate(test.db, [])).rejects.toThrow("0009_future");
  });
});

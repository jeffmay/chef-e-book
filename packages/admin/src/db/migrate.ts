import { readdir, readFile } from "node:fs/promises";
import { Companion } from "@recipe-book/shared";
import { type } from "arktype";
import type { Db } from "./db.ts";
import { readRows } from "./rows.ts";

export type Migration = { version: string; sql: string };

const MIGRATIONS_DIR = new URL("../../migrations/", import.meta.url);
const MIGRATION_FILE = /^(\d{4}_[a-z0-9_]+)\.sql$/;
/**
 * Every instance migrating the same Postgres database waits on this lock, so each file runs once.
 * PGlite serves one connection, so there it only ever waits on itself; two processes never share
 * a PGlite folder.
 */
const MIGRATION_LOCK = 0x63686566;

const AppliedMigration = Companion("AppliedMigration", type({ version: "string" }));

/** The migration files, `NNNN_name.sql`, in the order they run. */
export async function loadMigrations(dir: URL = MIGRATIONS_DIR): Promise<Migration[]> {
  const versions = (await readdir(dir))
    .map((name) => MIGRATION_FILE.exec(name)?.[1])
    .filter((version) => version !== undefined)
    .sort();
  return Promise.all(
    versions.map(async (version) => ({
      version,
      sql: await readFile(new URL(`${version}.sql`, dir), "utf8"),
    })),
  );
}

/**
 * Brings the database up to date: runs, in order and in one transaction, every migration not yet
 * recorded in `schema_migrations`. Returns the versions it ran. Refuses a database that has
 * migrations this build does not know, which a newer build wrote.
 *
 * Because they share one transaction, a run either applies every pending migration or none, but a
 * migration cannot use what Postgres refuses inside a transaction (`CREATE INDEX CONCURRENTLY`,
 * `VACUUM`, `ALTER TYPE … ADD VALUE` before Postgres 12). The first migration that needs one must
 * change this function first, for example to run that file on its own outside the transaction.
 */
export async function migrate(
  db: Db,
  migrations?: readonly Migration[],
  now: () => number = Date.now,
): Promise<string[]> {
  const files = migrations ?? (await loadMigrations());
  return db.transaction(async (tx) => {
    await tx.query("SELECT pg_advisory_xact_lock($1)", [MIGRATION_LOCK]);
    await tx.exec(
      "CREATE TABLE IF NOT EXISTS schema_migrations (version text PRIMARY KEY, applied_at bigint NOT NULL)",
    );
    const applied = new Set(
      readRows(
        AppliedMigration,
        (await tx.query("SELECT version FROM schema_migrations")).rows,
      ).map((row) => row.version),
    );
    const known = new Set(files.map((file) => file.version));
    const unknown = [...applied].filter((version) => !known.has(version));
    if (unknown.length > 0) {
      throw new Error(
        `The admin database has migrations this build does not know (${unknown.join(", ")}). ` +
          "Run a newer build.",
      );
    }
    const ran: string[] = [];
    for (const file of files) {
      if (applied.has(file.version)) continue;
      await tx.exec(file.sql);
      await tx.query("INSERT INTO schema_migrations (version, applied_at) VALUES ($1, $2)", [
        file.version,
        now(),
      ]);
      ran.push(file.version);
    }
    return ran;
  });
}

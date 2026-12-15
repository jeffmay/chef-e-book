import { PGlite } from "@electric-sql/pglite";
import { PGLiteSocketServer } from "@electric-sql/pglite-socket";
import type { Db } from "../db/db.ts";
import { INT8_OID, parseInt8 } from "../db/db.ts";
import { migrate } from "../db/migrate.ts";
import { createPgDb } from "../db/pgDb.ts";
import { createPgliteDb } from "../db/pgliteDb.ts";

/** A database for one test, and how to throw it away. */
export type TestDb = { db: Db; dispose: () => Promise<void> };

/** An in-memory PGlite database. */
export async function pgliteTestDb(): Promise<TestDb> {
  const db = createPgliteDb();
  return { db, dispose: () => db.close() };
}

/**
 * The `pg` adapter against a real Postgres wire connection: PGlite served on a free local port, so
 * the adapter that production uses is tested without a Postgres install.
 */
export async function pgTestDb(): Promise<TestDb> {
  const pglite = new PGlite({ parsers: { [INT8_OID]: parseInt8 } });
  const server = new PGLiteSocketServer({ db: pglite, port: 0, maxConnections: 10 });
  await server.start();
  const db = createPgDb(`postgres://postgres@${server.getServerConn()}/postgres?sslmode=disable`);
  return {
    db,
    dispose: async () => {
      await db.close();
      await server.stop();
      await pglite.close();
    },
  };
}

/** An in-memory database with every migration applied: what most admin tests start from. */
export async function migratedTestDb(): Promise<TestDb> {
  const test = await pgliteTestDb();
  await migrate(test.db);
  return test;
}

/** {@link pgTestDb} with every migration applied. */
export async function migratedPgTestDb(): Promise<TestDb> {
  const test = await pgTestDb();
  await migrate(test.db);
  return test;
}

/**
 * Both adapters, each opening a migrated database, for `describe.each`: what tests of SQL that
 * production runs through `pg` use, so a difference between the adapters shows up there.
 */
export const MIGRATED_ADAPTERS = [
  { adapter: "pglite", open: migratedTestDb },
  { adapter: "pg", open: migratedPgTestDb },
] as const;

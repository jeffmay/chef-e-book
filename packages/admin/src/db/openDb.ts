import { Companion } from "@recipe-book/shared";
import { type } from "arktype";
import type { Db } from "./db.ts";
import { createPgDb } from "./pgDb.ts";
import { createPgliteDb } from "./pgliteDb.ts";

const PGLITE_PREFIX = "pglite://";

/**
 * Where the admin database is:
 * - `postgres://…` or `postgresql://…`: a Postgres server (15 or later).
 * - `pglite://<folder>`: PGlite in a folder, relative to where the server runs.
 * - `memory://`: PGlite in memory, gone when the process ends (tests).
 */
export const DatabaseUrl = Companion(
  "DatabaseUrl",
  type("string").narrow(
    (url, ctx) =>
      url === "memory://" ||
      (url.startsWith(PGLITE_PREFIX) && url.length > PGLITE_PREFIX.length) ||
      /^postgres(ql)?:\/\/./.test(url) ||
      ctx.mustBe("memory://, pglite://<folder>, or a postgres:// URL"),
  ),
);
export type DatabaseUrl = typeof DatabaseUrl.type.infer;

/**
 * Opens the database a {@link DatabaseUrl} names. It is not migrated: call `migrate` next.
 * `pool_max` caps the connections of a Postgres pool (ignored by PGlite).
 */
export function openDb(url: DatabaseUrl, options: { pool_max?: number } = {}): Db {
  if (url === "memory://") return createPgliteDb();
  if (url.startsWith(PGLITE_PREFIX)) return createPgliteDb(url.slice(PGLITE_PREFIX.length));
  return createPgDb(url, options.pool_max === undefined ? {} : { max: options.pool_max });
}

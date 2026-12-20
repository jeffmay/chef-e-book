import { mkdirSync } from "node:fs";
import { PGlite, type Transaction } from "@electric-sql/pglite";
import type { Db, QueryResult, Queryable, SqlParam } from "./db.ts";
import { INT8_OID, parseInt8 } from "./db.ts";

function queryable(client: PGlite | Transaction): Queryable {
  return {
    async query(sql: string, params: readonly SqlParam[] = []): Promise<QueryResult> {
      const result = await client.query(sql, [...params]);
      return { rows: result.rows, affected: result.affectedRows ?? 0 };
    },
    async exec(sql: string): Promise<void> {
      await client.exec(sql);
    },
  };
}

/**
 * The admin database in PGlite: in a folder (`dataDir`), or in memory when it is undefined. One
 * process at a time may open a folder, and its missing parent folders are made first (PGlite makes
 * only the last one, so a first start with no `data` folder would fail).
 */
export function createPgliteDb(dataDir?: string): Db {
  if (dataDir !== undefined) mkdirSync(dataDir, { recursive: true });
  const db = new PGlite({
    ...(dataDir !== undefined && { dataDir }),
    parsers: { [INT8_OID]: parseInt8 },
  });
  return {
    ...queryable(db),
    transaction: <T>(work: (tx: Queryable) => Promise<T>) =>
      db.transaction((tx) => work(queryable(tx))),
    close: () => db.close(),
  };
}

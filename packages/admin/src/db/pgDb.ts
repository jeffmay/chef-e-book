import pg from "pg";
import type { Db, QueryResult, Queryable, SqlParam } from "./db.ts";
import { INT8_OID, parseInt8 } from "./db.ts";

type Client = Pick<pg.PoolClient, "query">;

function queryable(client: Client): Queryable {
  return {
    async query(sql: string, params: readonly SqlParam[] = []): Promise<QueryResult> {
      const result = await client.query(sql, [...params]);
      return { rows: result.rows, affected: result.rowCount ?? 0 };
    },
    async exec(sql: string): Promise<void> {
      await client.query(sql);
    },
  };
}

/**
 * The admin database on a Postgres server (15 or later), through a `pg` connection pool. `max` caps
 * the pool (10 by default): a serverless function handles one request at a time and many run at
 * once, so each should hold one or two connections, not ten.
 */
export function createPgDb(connectionString: string, options: { max?: number } = {}): Db {
  // Only this pool reads bigints as numbers: `pg.types` is global to the process
  const types = new pg.TypeOverrides();
  types.setTypeParser(INT8_OID, parseInt8);
  const pool = new pg.Pool({
    connectionString,
    types,
    ...(options.max !== undefined ? { max: options.max } : {}),
  });
  return {
    ...queryable(pool),
    async transaction<T>(work: (tx: Queryable) => Promise<T>): Promise<T> {
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        const result = await work(queryable(client));
        await client.query("COMMIT");
        return result;
      } catch (error) {
        await client.query("ROLLBACK");
        throw error;
      } finally {
        client.release();
      }
    },
    close: () => pool.end(),
  };
}

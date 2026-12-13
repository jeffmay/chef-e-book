/** A value a query parameter may take. Epoch-millisecond times are plain numbers. */
/** A query parameter. A string array binds to `text[]` (use `= ANY($1::text[])`). */
export type SqlParam = string | number | boolean | null | readonly string[];

export type QueryResult = {
  /** The rows, unvalidated: read them with `readRows` or `readRow` (`rows.ts`). */
  rows: unknown[];
  /** How many rows an `INSERT`, `UPDATE` or `DELETE` changed. */
  affected: number;
};

/** Something queries run on: the database, or one transaction of it. */
export interface Queryable {
  /** Runs one statement with `$1`-style parameters. */
  query(sql: string, params?: readonly SqlParam[]): Promise<QueryResult>;
  /** Runs a script of statements with no parameters (migrations). */
  exec(sql: string): Promise<void>;
}

/**
 * The admin database. Two adapters implement it: `pg` for a Postgres server and PGlite (Postgres
 * compiled to WebAssembly) for a local folder or memory, so `npm run server` and the tests need no
 * database installed.
 */
export interface Db extends Queryable {
  /** Runs `work` in one transaction: committed when it resolves, rolled back when it rejects. */
  transaction<T>(work: (tx: Queryable) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}

/** Postgres's type id for `bigint` (int8). */
export const INT8_OID = 20;

/**
 * Reads a `bigint` as a JavaScript number. Every `bigint` column holds epoch milliseconds or a
 * count, far below 2^53, so a value that would lose precision means the data is wrong.
 */
export function parseInt8(text: string): number {
  const value = Number(text);
  if (!Number.isSafeInteger(value)) {
    throw new Error(`A bigint column holds ${text}, which is not a safe integer.`);
  }
  return value;
}

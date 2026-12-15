import type { Db, Queryable } from "../db/db.ts";

/**
 * The database as a writer sees it when another commits just after its checks (another server
 * starting, another admin pressing the same button): queries matching `hide` find nothing, as if
 * they ran before the other's commit. Only the first `times` matches are hidden, so a later look
 * sees the commit. `sql` records every statement, in order.
 */
export function staleView(db: Db, hide: RegExp, times = Infinity): Db & { sql: string[] } {
  const sql: string[] = [];
  let hidden = 0;
  const stale = (q: Queryable): Queryable => ({
    query: async (text, params) => {
      sql.push(text);
      if (hidden < times && hide.test(text)) {
        hidden++;
        return { rows: [], affected: 0 };
      }
      return q.query(text, params);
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

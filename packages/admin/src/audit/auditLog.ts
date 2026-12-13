import type { JsonObject, ReadonlyDeep } from "type-fest";
import type { Queryable } from "../db/db.ts";
import type { ServerUserId } from "../types/ids.ts";

/** What happened, to what, and who did it (absent for the server itself or the CLI). */
export type AuditEntry = {
  actor?: ServerUserId;
  /** snake_case, such as `bootstrap_created` or `grant_added`. */
  action: string;
  target_kind: string;
  target_id: string;
  detail?: JsonObject;
};

/**
 * Records one change in the audit log. Call it inside the transaction that makes the change, so
 * the log never says something happened that did not.
 */
export async function recordAudit(
  q: Queryable,
  entry: ReadonlyDeep<AuditEntry>,
  now: number,
): Promise<void> {
  await q.query(
    "INSERT INTO audit_log (actor_server_user_id, action, target_kind, target_id, detail, at) VALUES ($1, $2, $3, $4, $5::jsonb, $6)",
    [
      entry.actor ?? null,
      entry.action,
      entry.target_kind,
      entry.target_id,
      JSON.stringify(entry.detail ?? {}),
      now,
    ],
  );
}

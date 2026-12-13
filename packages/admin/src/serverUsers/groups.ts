import { Companion } from "@recipe-book/shared";
import { type } from "arktype";
import type { Queryable } from "../db/db.ts";
import { readRow } from "../db/rows.ts";
import { GroupId, type ServerUserId } from "../types/ids.ts";

const GroupRow = Companion(
  "GroupRow",
  type({ id: GroupId.type, name: "string", created_at: "number.epoch" }),
);
export type GroupRow = typeof GroupRow.type.infer;

export async function getGroup(q: Queryable, id: GroupId): Promise<GroupRow | undefined> {
  const result = await q.query("SELECT id, name, created_at FROM groups WHERE id = $1", [id]);
  return readRow(GroupRow, result.rows);
}

/** Adds a server user to a group. Adding one already in it changes nothing. */
export async function addGroupMember(
  q: Queryable,
  groupId: GroupId,
  serverUserId: ServerUserId,
  addedBy: ServerUserId | undefined,
  now: number,
): Promise<void> {
  await q.query(
    "INSERT INTO group_members (group_id, server_user_id, added_at, added_by) VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING",
    [groupId, serverUserId, now, addedBy ?? null],
  );
}

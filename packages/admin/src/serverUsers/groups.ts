import { Companion, randomId } from "@recipe-book/shared";
import { type } from "arktype";
import type { Queryable } from "../db/db.ts";
import { readRow, readRows } from "../db/rows.ts";
import { GroupId, ServerUserId } from "../types/ids.ts";

const GroupRow = Companion(
  "GroupRow",
  type({ id: GroupId.type, name: "string", created_at: "number.epoch" }),
);
export type GroupRow = typeof GroupRow.type.infer;

const GroupSummary = Companion(
  "GroupSummary",
  GroupRow.type.and({ member_count: "number.integer >= 0" }),
);
export type GroupSummary = typeof GroupSummary.type.infer;

const GroupMember = Companion(
  "GroupMember",
  type({
    server_user_id: ServerUserId.type,
    username: "string",
    added_at: "number.epoch",
    added_by_username: "string | null",
  }),
);
export type GroupMember = typeof GroupMember.type.infer;

/** A group name: what the console shows and what a personal license's group is named after. */
export const GroupName = Companion("GroupName", type("string.trim").to("1 <= string <= 64"));

export async function getGroup(q: Queryable, id: GroupId): Promise<GroupRow | undefined> {
  const result = await q.query("SELECT id, name, created_at FROM groups WHERE id = $1", [id]);
  return readRow(GroupRow, result.rows);
}

export async function findGroupByName(q: Queryable, name: string): Promise<GroupRow | undefined> {
  const result = await q.query("SELECT id, name, created_at FROM groups WHERE name = $1", [name]);
  return readRow(GroupRow, result.rows);
}

/** Every group with its member count, by name. */
export async function listGroups(q: Queryable): Promise<GroupSummary[]> {
  const result = await q.query(
    `SELECT g.id, g.name, g.created_at, count(m.server_user_id)::int AS member_count
     FROM groups g LEFT JOIN group_members m ON m.group_id = g.id
     GROUP BY g.id ORDER BY g.name`,
  );
  return readRows(GroupSummary, result.rows);
}

/** Makes a group. Returns `undefined` when the name is taken. */
export async function createGroup(
  q: Queryable,
  name: string,
  createdBy: ServerUserId | undefined,
  now: number,
): Promise<GroupRow | undefined> {
  const result = await q.query(
    `INSERT INTO groups (id, name, created_at, created_by) VALUES ($1, $2, $3, $4)
     ON CONFLICT (name) DO NOTHING RETURNING id, name, created_at`,
    [randomId(GroupId), name, now, createdBy ?? null],
  );
  return readRow(GroupRow, result.rows);
}

export async function groupMembers(q: Queryable, groupId: GroupId): Promise<GroupMember[]> {
  const result = await q.query(
    `SELECT m.server_user_id, u.username, m.added_at, a.username AS added_by_username
     FROM group_members m
     JOIN server_users u ON u.id = m.server_user_id
     LEFT JOIN server_users a ON a.id = m.added_by
     WHERE m.group_id = $1 ORDER BY u.username`,
    [groupId],
  );
  return readRows(GroupMember, result.rows);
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

/** Takes a server user out of a group. False when they were not in it. */
export async function removeGroupMember(
  q: Queryable,
  groupId: GroupId,
  serverUserId: ServerUserId,
): Promise<boolean> {
  const result = await q.query(
    "DELETE FROM group_members WHERE group_id = $1 AND server_user_id = $2",
    [groupId, serverUserId],
  );
  return result.affected === 1;
}

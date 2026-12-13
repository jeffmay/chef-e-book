import { Companion } from "@recipe-book/shared";
import { type } from "arktype";
import type { Queryable } from "../db/db.ts";
import { readRows } from "../db/rows.ts";
import { GroupId, ServerUserId } from "../types/ids.ts";
import { listGrants, ServerUser, type StoredGrant } from "./serverUserRepository.ts";

/** Every group membership on the server, by server user. Small enough to load per request. */
export type Memberships = ReadonlyMap<ServerUserId, readonly GroupId[]>;

const MembershipRow = Companion(
  "MembershipRow",
  type({ server_user_id: ServerUserId.type, group_id: GroupId.type }),
);

export async function loadMemberships(q: Queryable): Promise<Memberships> {
  const result = await q.query(
    "SELECT server_user_id, group_id FROM group_members ORDER BY server_user_id, group_id",
  );
  const memberships = new Map<ServerUserId, GroupId[]>();
  for (const row of readRows(MembershipRow, result.rows)) {
    memberships.set(row.server_user_id, [
      ...(memberships.get(row.server_user_id) ?? []),
      row.group_id,
    ]);
  }
  return memberships;
}

/** `groupsOf` for the permission rules, over loaded memberships. */
export function groupsOfFn(memberships: Memberships): (id: ServerUserId) => readonly GroupId[] {
  return (id) => memberships.get(id) ?? [];
}

const GroupNameRow = Companion("GroupNameRow", type({ id: GroupId.type, name: "string" }));

/** Every group's name, by id. */
export async function loadGroupNames(q: Queryable): Promise<ReadonlyMap<GroupId, string>> {
  const result = await q.query("SELECT id, name FROM groups");
  return new Map(readRows(GroupNameRow, result.rows).map((row) => [row.id, row.name]));
}

/** An admin: a server user holding at least one grant. */
export type AdminSummary = { user: ServerUser; grants: StoredGrant[] };

/** Every server user that holds a grant, by username. */
export async function listAdmins(q: Queryable): Promise<AdminSummary[]> {
  const result = await q.query(
    `SELECT id, username, password_hash, totp_secret_enc, totp_confirmed_at, totp_last_step, is_bootstrap, created_at, created_by, disabled_at
     FROM server_users WHERE id IN (SELECT server_user_id FROM grants) ORDER BY username`,
  );
  return Promise.all(
    readRows(ServerUser, result.rows).map(async (user) => ({
      user,
      grants: await listGrants(q, user.id),
    })),
  );
}

/** Whether a server user can log in to the console: a password and a confirmed TOTP secret. */
export function hasConsoleCredentials(user: ServerUser): boolean {
  return (
    user.password_hash !== null && user.totp_secret_enc !== null && user.totp_confirmed_at !== null
  );
}

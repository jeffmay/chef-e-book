import { Companion, randomId } from "@recipe-book/shared";
import { type } from "arktype";
import type { ReadonlyDeep } from "type-fest";
import type { Queryable } from "../db/db.ts";
import { isUniqueViolation } from "../db/errors.ts";
import { containsPattern } from "../db/like.ts";
import { readRow, readRows } from "../db/rows.ts";
import { AdminRole, type Grant, GrantScope } from "../permissions/grant.ts";
import { GrantId, GroupId, ServerUserId } from "../types/ids.ts";

/** A server user as stored. Absent values are `null`, as the database gives them. */
export const ServerUser = Companion(
  "ServerUser",
  type({
    id: ServerUserId.type,
    username: "string",
    password_hash: "string | null",
    /** Sealed with the `SecretBox`; open it only to check a code. */
    totp_secret_enc: "string | null",
    totp_confirmed_at: "number.epoch | null",
    totp_last_step: "number.integer | null",
    is_bootstrap: "boolean",
    created_at: "number.epoch",
    created_by: ServerUserId.type.or(type.null),
    disabled_at: "number.epoch | null",
  }),
);
export type ServerUser = typeof ServerUser.type.infer;

const SERVER_USER_COLUMNS =
  "id, username, password_hash, totp_secret_enc, totp_confirmed_at, totp_last_step, is_bootstrap, created_at, created_by, disabled_at";

/** A grant as stored: the grant, plus who holds it, who gave it and when. */
export type StoredGrant = Grant & {
  id: GrantId;
  server_user_id: ServerUserId;
  granted_by: ServerUserId | null;
  created_at: number;
};

const GrantRow = Companion(
  "GrantRow",
  type({
    id: GrantId.type,
    server_user_id: ServerUserId.type,
    role: AdminRole.type,
    scope_kind: "'global' | 'group' | 'server_user'",
    scope_id: "string | null",
    granted_by: ServerUserId.type.or(type.null),
    created_at: "number.epoch",
  }),
);

function toStoredGrant(row: typeof GrantRow.type.infer): StoredGrant {
  const scope = GrantScope.type(
    row.scope_kind === "global" ? { kind: "global" } : { kind: row.scope_kind, id: row.scope_id },
  );
  if (scope instanceof type.errors) {
    throw new Error(`Grant ${row.id} has an invalid scope: ${scope.summary}`);
  }
  return {
    id: row.id,
    server_user_id: row.server_user_id,
    role: row.role,
    scope,
    granted_by: row.granted_by,
    created_at: row.created_at,
  };
}

export type NewServerUser = {
  /** A fresh random id when absent. */
  id?: ServerUserId;
  username: string;
  password_hash?: string;
  totp_secret_enc?: string;
  totp_confirmed_at?: number;
  totp_last_step?: number;
  is_bootstrap?: boolean;
  created_by?: ServerUserId;
};

/**
 * Whether `error` is an insert refused because another server user holds the username: what an
 * insert meets when someone else made it between a caller's lookup and its insert.
 */
export function isUsernameTaken(error: unknown): boolean {
  return isUniqueViolation(error, "server_users_username_key");
}

/** Adds a server user. Rejects when the username is taken (see {@link isUsernameTaken}). */
export async function insertServerUser(
  q: Queryable,
  user: ReadonlyDeep<NewServerUser>,
  now: number,
): Promise<ServerUser> {
  const inserted = await insertServerUserRow(q, user, now, "");
  if (inserted === undefined) throw new Error("Inserting a server user returned nothing");
  return inserted;
}

/**
 * Adds a server user, or answers `undefined` when the username is taken, even by a writer that
 * committed a moment ago. Unlike a refused insert, this leaves a transaction usable, so a caller
 * can try another name in the same one.
 */
export async function insertServerUserIfFree(
  q: Queryable,
  user: ReadonlyDeep<NewServerUser>,
  now: number,
): Promise<ServerUser | undefined> {
  return insertServerUserRow(q, user, now, "ON CONFLICT (username) DO NOTHING");
}

async function insertServerUserRow(
  q: Queryable,
  user: ReadonlyDeep<NewServerUser>,
  now: number,
  onConflict: "" | "ON CONFLICT (username) DO NOTHING",
): Promise<ServerUser | undefined> {
  const result = await q.query(
    `INSERT INTO server_users (id, username, password_hash, totp_secret_enc, totp_confirmed_at, totp_last_step, is_bootstrap, created_at, created_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) ${onConflict} RETURNING ${SERVER_USER_COLUMNS}`,
    [
      user.id ?? randomId(ServerUserId),
      user.username,
      user.password_hash ?? null,
      user.totp_secret_enc ?? null,
      user.totp_confirmed_at ?? null,
      user.totp_last_step ?? null,
      user.is_bootstrap ?? false,
      now,
      user.created_by ?? null,
    ],
  );
  return readRow(ServerUser, result.rows);
}

export async function getServerUser(
  q: Queryable,
  id: ServerUserId,
): Promise<ServerUser | undefined> {
  const result = await q.query(`SELECT ${SERVER_USER_COLUMNS} FROM server_users WHERE id = $1`, [
    id,
  ]);
  return readRow(ServerUser, result.rows);
}

export async function findServerUserByUsername(
  q: Queryable,
  username: string,
): Promise<ServerUser | undefined> {
  const result = await q.query(
    `SELECT ${SERVER_USER_COLUMNS} FROM server_users WHERE username = $1`,
    [username],
  );
  return readRow(ServerUser, result.rows);
}

/** Server users whose username or id contains `text` (case ignored), in a group if given. */
export async function listServerUsers(
  q: Queryable,
  filter: {
    text?: string | undefined;
    group_id?: GroupId | undefined;
    limit?: number | undefined;
  } = {},
): Promise<ServerUser[]> {
  const where: string[] = [];
  const params: (string | number)[] = [];
  if (filter.text !== undefined && filter.text.trim() !== "") {
    params.push(containsPattern(filter.text));
    where.push(`(lower(username) LIKE $${params.length} OR lower(id) LIKE $${params.length})`);
  }
  if (filter.group_id !== undefined) {
    params.push(filter.group_id);
    where.push(
      `id IN (SELECT server_user_id FROM group_members WHERE group_id = $${params.length})`,
    );
  }
  params.push(filter.limit ?? 500);
  const result = await q.query(
    `SELECT ${SERVER_USER_COLUMNS} FROM server_users
     ${where.length === 0 ? "" : `WHERE ${where.join(" AND ")}`}
     ORDER BY username LIMIT $${params.length}`,
    params,
  );
  return readRows(ServerUser, result.rows);
}

/**
 * Deletes a server user with their grants, group memberships, links and sessions. Their book users
 * stay, unlinked. Never the bootstrap admin: returns false for it.
 */
export async function deleteServerUser(q: Queryable, id: ServerUserId): Promise<boolean> {
  const result = await q.query("DELETE FROM server_users WHERE id = $1 AND NOT is_bootstrap", [id]);
  return result.affected === 1;
}

/** The server user the first-run wizard made, if it has run. */
export async function getBootstrapAdmin(q: Queryable): Promise<ServerUser | undefined> {
  const result = await q.query(
    `SELECT ${SERVER_USER_COLUMNS} FROM server_users WHERE is_bootstrap`,
  );
  return readRow(ServerUser, result.rows);
}

export async function setPasswordHash(
  q: Queryable,
  id: ServerUserId,
  passwordHash: string,
): Promise<void> {
  await q.query("UPDATE server_users SET password_hash = $2 WHERE id = $1", [id, passwordHash]);
}

/** Stores a newly confirmed TOTP secret, with the step of the code that confirmed it. */
export async function setTotp(
  q: Queryable,
  id: ServerUserId,
  sealedSecret: string,
  confirmedAt: number,
  step: number,
): Promise<void> {
  await q.query(
    "UPDATE server_users SET totp_secret_enc = $2, totp_confirmed_at = $3, totp_last_step = $4 WHERE id = $1",
    [id, sealedSecret, confirmedAt, step],
  );
}

/**
 * Records that a TOTP code for `step` was used. `false` when that step (or a later one) already
 * was, so a code seen over someone's shoulder cannot be used again. Atomic, so two logins racing
 * with one code cannot both win.
 */
export async function useTotpStep(q: Queryable, id: ServerUserId, step: number): Promise<boolean> {
  const result = await q.query(
    "UPDATE server_users SET totp_last_step = $2 WHERE id = $1 AND (totp_last_step IS NULL OR totp_last_step < $2)",
    [id, step],
  );
  return result.affected === 1;
}

export async function listGrants(q: Queryable, id: ServerUserId): Promise<StoredGrant[]> {
  const result = await q.query(
    "SELECT id, server_user_id, role, scope_kind, scope_id, granted_by, created_at FROM grants WHERE server_user_id = $1 ORDER BY created_at, id",
    [id],
  );
  return readRows(GrantRow, result.rows).map(toStoredGrant);
}

/** Gives `grant` to a server user. Giving one it already holds changes nothing. */
export async function addGrant(
  q: Queryable,
  id: ServerUserId,
  grant: ReadonlyDeep<Grant>,
  grantedBy: ServerUserId | undefined,
  now: number,
): Promise<void> {
  await q.query(
    `INSERT INTO grants (id, server_user_id, role, scope_kind, scope_id, granted_by, created_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7) ON CONFLICT DO NOTHING`,
    [
      randomId(GrantId),
      id,
      grant.role,
      grant.scope.kind,
      grant.scope.kind === "global" ? null : grant.scope.id,
      grantedBy ?? null,
      now,
    ],
  );
}

/** One grant by its id. */
export async function getGrant(q: Queryable, grantId: GrantId): Promise<StoredGrant | undefined> {
  const result = await q.query(
    "SELECT id, server_user_id, role, scope_kind, scope_id, granted_by, created_at FROM grants WHERE id = $1",
    [grantId],
  );
  const row = readRow(GrantRow, result.rows);
  return row === undefined ? undefined : toStoredGrant(row);
}

export async function removeGrant(q: Queryable, grantId: GrantId): Promise<boolean> {
  return (await q.query("DELETE FROM grants WHERE id = $1", [grantId])).affected === 1;
}

const GroupIdRow = Companion("GroupIdRow", type({ group_id: GroupId.type }));

/** The groups a server user is in. */
export async function groupIdsOf(q: Queryable, id: ServerUserId): Promise<GroupId[]> {
  const result = await q.query(
    "SELECT group_id FROM group_members WHERE server_user_id = $1 ORDER BY group_id",
    [id],
  );
  return readRows(GroupIdRow, result.rows).map((row) => row.group_id);
}

/** Logs a server user out of the console everywhere. */
export async function endAdminSessions(q: Queryable, id: ServerUserId): Promise<void> {
  await q.query("DELETE FROM admin_sessions WHERE server_user_id = $1", [id]);
}

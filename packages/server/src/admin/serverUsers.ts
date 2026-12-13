import {
  activeLicensesOf,
  findServerUserByUsername,
  getBookUser,
  insertServerUser,
  linkBookUser,
  type Queryable,
  recordAudit,
  recordBookUserSeen,
  type ServerUserId,
} from "@recipe-book/admin";
import type { ServerUserResponse, UserId } from "@recipe-book/shared";

/** The server user a book user is linked to, with the licenses running for it at `now`. */
export async function serverUserSummary(
  q: Queryable,
  userId: UserId,
  now: number,
): Promise<ServerUserResponse> {
  const row = await getBookUser(q, userId);
  if (row?.server_user_id === null || row?.server_user_id === undefined) {
    return { server_user: null };
  }
  if (row.server_username === null) return { server_user: null };
  const licenses = await activeLicensesOf(q, row.server_user_id, now);
  return {
    server_user: {
      id: row.server_user_id,
      username: row.server_username,
      licensed: licenses.length > 0,
      licenses: licenses.map((license) => ({
        id: license.id,
        kind_name: license.kind_name,
        group_name: license.group_name,
        starts_at: license.starts_at,
        ends_at: license.ends_at,
      })),
    },
  };
}

/**
 * The server user a book user is linked to. A book user with none gets a new one named after
 * their username (with a number after it when that is taken), linked `via: license`: the first
 * step of asking for a license is adding a contact, and contacts belong to server users.
 * Run it inside a transaction.
 */
export async function ensureServerUser(
  q: Queryable,
  userId: UserId,
  username: string,
  now: number,
): Promise<ServerUserId> {
  await recordBookUserSeen(q, { id: userId, username }, now);
  const row = await getBookUser(q, userId);
  if (row?.server_user_id !== null && row?.server_user_id !== undefined) {
    return row.server_user_id;
  }
  let name = username;
  for (let n = 2; (await findServerUserByUsername(q, name)) !== undefined; n++) {
    name = `${username}-${n}`;
  }
  const made = await insertServerUser(q, { username: name }, now);
  await linkBookUser(q, userId, made.id, "license", now);
  await recordAudit(
    q,
    {
      action: "server_user_created",
      target_kind: "server_user",
      target_id: made.id,
      detail: { for_book_user_id: userId, via: "license" },
    },
    now,
  );
  return made.id;
}

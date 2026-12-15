import { activeLicensesOf, getBookUser, type Queryable } from "@recipe-book/admin";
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

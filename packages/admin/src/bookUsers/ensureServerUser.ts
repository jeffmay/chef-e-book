import type { BookUserId } from "@recipe-book/shared";
import { recordAudit } from "../audit/auditLog.ts";
import type { Queryable } from "../db/db.ts";
import {
  deleteServerUser,
  insertServerUserIfFree,
  type ServerUser,
} from "../serverUsers/serverUserRepository.ts";
import type { ServerUserId } from "../types/ids.ts";
import { getBookUser, linkBookUser, recordBookUserSeen } from "./bookUserRepository.ts";

/** The first key of the advisory lock one book user's server user is made under ("chef"). */
const ENSURE_SERVER_USER_LOCK = 0x63686566;

/**
 * The server user a book user is linked to. A book user with none gets a new one named after
 * their username (with a number after it when that is taken), linked `via: license`: the first
 * step of asking for a license is adding a contact, and contacts belong to server users.
 *
 * Run it inside a transaction. It holds a lock on the book user until that transaction ends, so
 * two first contacts sent at once make one server user between them. A name someone else takes
 * meanwhile moves on to the next number, and a link an admin makes meanwhile wins over the new
 * server user, which is taken back.
 */
export async function ensureServerUser(
  q: Queryable,
  bookUserId: BookUserId,
  username: string,
  now: number,
): Promise<ServerUserId> {
  await q.query("SELECT pg_advisory_xact_lock($1, hashtext($2))", [
    ENSURE_SERVER_USER_LOCK,
    bookUserId,
  ]);
  await recordBookUserSeen(q, { id: bookUserId, username }, now);
  const linked = await linkedServerUser(q, bookUserId);
  if (linked !== undefined) return linked;

  let made: ServerUser | undefined;
  for (let n = 1; made === undefined; n++) {
    const name = n === 1 ? username : `${username}-${n}`;
    made = await insertServerUserIfFree(q, { username: name }, now);
  }
  if (!(await linkBookUser(q, bookUserId, made.id, "license", now))) {
    // An admin linked them from the console, which takes no lock, after the check above
    await deleteServerUser(q, made.id);
    const theirs = await linkedServerUser(q, bookUserId);
    if (theirs === undefined) throw new Error(`Book user ${bookUserId} could not be linked`);
    return theirs;
  }
  await recordAudit(
    q,
    {
      action: "server_user_created",
      target_kind: "server_user",
      target_id: made.id,
      detail: { for_book_user_id: bookUserId, via: "license" },
    },
    now,
  );
  return made.id;
}

async function linkedServerUser(
  q: Queryable,
  bookUserId: BookUserId,
): Promise<ServerUserId | undefined> {
  return (await getBookUser(q, bookUserId))?.server_user_id ?? undefined;
}

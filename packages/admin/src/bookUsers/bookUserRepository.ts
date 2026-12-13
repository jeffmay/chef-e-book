import { BookUserId, Companion, EnumCompanion } from "@recipe-book/shared";
import { type } from "arktype";
import type { Queryable } from "../db/db.ts";
import { containsPattern } from "../db/like.ts";
import { readRow, readRows } from "../db/rows.ts";
import type { GroupId } from "../types/ids.ts";
import { ServerUserId } from "../types/ids.ts";

/** How a book user came to be linked to their server user. */
export const LinkedVia = EnumCompanion("LinkedVia", ["license", "code", "admin"]);
export type LinkedVia = typeof LinkedVia.type.infer;

/**
 * A book user this server has seen (joined, logged in or synced), as the admin database knows them:
 * the sync server keeps their account; this row only lets the console list and link them.
 */
export const BookUserRow = Companion(
  "BookUserRow",
  type({
    id: BookUserId.type,
    username: "string | null",
    created_at: "number.epoch",
    last_seen_at: "number.epoch",
    server_user_id: ServerUserId.type.or(type.null),
    server_username: "string | null",
    linked_via: LinkedVia.type.or(type.null),
  }),
);
export type BookUserRow = typeof BookUserRow.type.infer;

const SELECT_BOOK_USERS = `SELECT b.id, b.username, b.created_at, b.last_seen_at,
    l.server_user_id, s.username AS server_username, l.linked_via
  FROM book_users b
  LEFT JOIN server_user_links l ON l.book_user_id = b.id
  LEFT JOIN server_users s ON s.id = l.server_user_id`;

/** Records that the sync server saw a book user, with the username it reserved for them, if any. */
export async function recordBookUserSeen(
  q: Queryable,
  user: { id: BookUserId; username?: string | undefined },
  now: number,
): Promise<void> {
  await q.query(
    `INSERT INTO book_users (id, username, created_at, last_seen_at) VALUES ($1, $2, $3, $3)
     ON CONFLICT (id) DO UPDATE SET username = EXCLUDED.username, last_seen_at = EXCLUDED.last_seen_at`,
    [user.id, user.username ?? null, now],
  );
}

export async function getBookUser(q: Queryable, id: BookUserId): Promise<BookUserRow | undefined> {
  const result = await q.query(`${SELECT_BOOK_USERS} WHERE b.id = $1`, [id]);
  return readRow(BookUserRow, result.rows);
}

export type BookUserFilter = {
  /** Part of a username or id, case ignored. */
  text?: string | undefined;
  /** Only book users whose server user is in this group. */
  group_id?: GroupId | undefined;
  /** Only book users linked to this server user. */
  server_user_id?: ServerUserId | undefined;
  /** Only book users with a license running at this time (through their server user's groups). */
  licensed_at?: number | undefined;
  limit?: number | undefined;
};

/** Book users matching `filter`, by username (those without one last), then id. */
export async function listBookUsers(
  q: Queryable,
  filter: BookUserFilter = {},
): Promise<BookUserRow[]> {
  const where: string[] = [];
  const params: (string | number)[] = [];
  if (filter.text !== undefined && filter.text.trim() !== "") {
    params.push(containsPattern(filter.text));
    where.push(`(lower(b.username) LIKE $${params.length} OR lower(b.id) LIKE $${params.length})`);
  }
  if (filter.server_user_id !== undefined) {
    params.push(filter.server_user_id);
    where.push(`l.server_user_id = $${params.length}`);
  }
  if (filter.group_id !== undefined) {
    params.push(filter.group_id);
    where.push(
      `l.server_user_id IN (SELECT server_user_id FROM group_members WHERE group_id = $${params.length})`,
    );
  }
  if (filter.licensed_at !== undefined) {
    params.push(filter.licensed_at);
    const now = `$${params.length}`;
    where.push(
      `l.server_user_id IN (SELECT m.server_user_id FROM group_members m
         JOIN group_licenses gl ON gl.group_id = m.group_id
         WHERE gl.starts_at <= ${now} AND (gl.ends_at IS NULL OR gl.ends_at > ${now}))`,
    );
  }
  params.push(filter.limit ?? 500);
  const result = await q.query(
    `${SELECT_BOOK_USERS} ${where.length === 0 ? "" : `WHERE ${where.join(" AND ")}`}
     ORDER BY b.username NULLS LAST, b.id LIMIT $${params.length}`,
    params,
  );
  return readRows(BookUserRow, result.rows);
}

/** Forgets a book user (and their link). The sync server removes their account itself. */
export async function deleteBookUser(q: Queryable, id: BookUserId): Promise<void> {
  await q.query("DELETE FROM book_users WHERE id = $1", [id]);
}

/**
 * Links a book user to a server user. Returns false when the book user is already linked (to any
 * server user): a book user has at most one, so a new link needs the old one removed first.
 */
export async function linkBookUser(
  q: Queryable,
  bookUserId: BookUserId,
  serverUserId: ServerUserId,
  via: LinkedVia,
  now: number,
): Promise<boolean> {
  const result = await q.query(
    `INSERT INTO server_user_links (book_user_id, server_user_id, linked_at, linked_via)
     VALUES ($1, $2, $3, $4) ON CONFLICT (book_user_id) DO NOTHING`,
    [bookUserId, serverUserId, now, via],
  );
  return result.affected === 1;
}

/** Removes a book user's link. Returns false when there was none. */
export async function unlinkBookUser(q: Queryable, bookUserId: BookUserId): Promise<boolean> {
  const result = await q.query("DELETE FROM server_user_links WHERE book_user_id = $1", [
    bookUserId,
  ]);
  return result.affected === 1;
}

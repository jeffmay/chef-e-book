import { BookUserId, Companion, LicenseRequestStatus, randomId } from "@recipe-book/shared";
import { type } from "arktype";
import type { Queryable } from "../db/db.ts";
import { readRow, readRows } from "../db/rows.ts";
import { addGroupMember, createGroup, findGroupByName } from "../serverUsers/groups.ts";
import type { GroupId } from "../types/ids.ts";
import { ContactId, LicenseKindId, LicenseRequestId, ServerUserId } from "../types/ids.ts";
import { assignLicense } from "./groupLicenses.ts";

/** A request, with the names the console and the app show beside it. */
export const LicenseRequest = Companion(
  "LicenseRequest",
  type({
    id: LicenseRequestId.type,
    server_user_id: ServerUserId.type,
    server_username: "string",
    book_user_id: BookUserId.type,
    book_username: "string | null",
    license_kind_id: LicenseKindId.type,
    kind_name: "string",
    contact_id: ContactId.type.or(type.null),
    contact_kind: "'email' | 'phone' | null",
    contact_value: "string | null",
    contact_verified: "boolean",
    status: LicenseRequestStatus.type,
    created_at: "number.epoch",
    decided_at: "number.epoch | null",
    decided_by_username: "string | null",
  }),
);
export type LicenseRequest = typeof LicenseRequest.type.infer;

const SELECT_REQUESTS = `SELECT r.id, r.server_user_id, s.username AS server_username, r.book_user_id,
    b.username AS book_username, r.license_kind_id, k.name AS kind_name, r.contact_id,
    c.kind AS contact_kind, c.value AS contact_value, (c.verified_at IS NOT NULL) AS contact_verified,
    r.status, r.created_at, r.decided_at, d.username AS decided_by_username
  FROM license_requests r
  JOIN server_users s ON s.id = r.server_user_id
  JOIN license_kinds k ON k.id = r.license_kind_id
  LEFT JOIN book_users b ON b.id = r.book_user_id
  LEFT JOIN contacts c ON c.id = r.contact_id
  LEFT JOIN server_users d ON d.id = r.decided_by`;

/**
 * Asks for a license for a server user. A server user has one pending request at a time: an
 * earlier one is withdrawn.
 */
export async function createLicenseRequest(
  q: Queryable,
  request: {
    server_user_id: ServerUserId;
    book_user_id: BookUserId;
    license_kind_id: LicenseKindId;
    contact_id: ContactId;
  },
  now: number,
): Promise<LicenseRequestId> {
  await q.query(
    "UPDATE license_requests SET status = 'withdrawn', decided_at = $2 WHERE server_user_id = $1 AND status = 'pending'",
    [request.server_user_id, now],
  );
  const id = randomId(LicenseRequestId);
  await q.query(
    `INSERT INTO license_requests (id, server_user_id, book_user_id, license_kind_id, contact_id, status, created_at)
     VALUES ($1, $2, $3, $4, $5, 'pending', $6)`,
    [
      id,
      request.server_user_id,
      request.book_user_id,
      request.license_kind_id,
      request.contact_id,
      now,
    ],
  );
  return id;
}

export async function getLicenseRequest(
  q: Queryable,
  id: LicenseRequestId,
): Promise<LicenseRequest | undefined> {
  const result = await q.query(`${SELECT_REQUESTS} WHERE r.id = $1`, [id]);
  return readRow(LicenseRequest, result.rows);
}

/** Requests, newest first, filtered by status and server user. */
export async function listLicenseRequests(
  q: Queryable,
  filter: {
    status?: LicenseRequestStatus | undefined;
    server_user_id?: ServerUserId | undefined;
    limit?: number | undefined;
  } = {},
): Promise<LicenseRequest[]> {
  const where: string[] = [];
  const params: (string | number)[] = [];
  if (filter.status !== undefined) {
    params.push(filter.status);
    where.push(`r.status = $${params.length}`);
  }
  if (filter.server_user_id !== undefined) {
    params.push(filter.server_user_id);
    where.push(`r.server_user_id = $${params.length}`);
  }
  params.push(filter.limit ?? 200);
  const result = await q.query(
    `${SELECT_REQUESTS} ${where.length === 0 ? "" : `WHERE ${where.join(" AND ")}`}
     ORDER BY r.created_at DESC, r.id LIMIT $${params.length}`,
    params,
  );
  return readRows(LicenseRequest, result.rows);
}

/** Closes a pending request. False when it was not pending. */
export async function decideLicenseRequest(
  q: Queryable,
  id: LicenseRequestId,
  status: "approved" | "declined" | "withdrawn",
  decidedBy: ServerUserId | undefined,
  now: number,
): Promise<boolean> {
  const result = await q.query(
    "UPDATE license_requests SET status = $2, decided_at = $3, decided_by = $4 WHERE id = $1 AND status = 'pending'",
    [id, status, now, decidedBy ?? null],
  );
  return result.affected === 1;
}

/** Where an approved license goes: a new personal group, or a group the server user is in. */
export type LicenseDestination = { kind: "personal" } | { kind: "group"; id: GroupId };

/**
 * The group a personal license goes to: the one named after the username when they are in it,
 * else a new one named after the username (with a number after it when that name is taken).
 */
async function personalGroup(
  q: Queryable,
  request: LicenseRequest,
  decidedBy: ServerUserId,
  now: number,
): Promise<GroupId> {
  for (let n = 1; ; n++) {
    const name = n === 1 ? request.server_username : `${request.server_username} (${n})`;
    const existing = await findGroupByName(q, name);
    if (existing === undefined) {
      const made = await createGroup(q, name, decidedBy, now);
      if (made === undefined) continue;
      await addGroupMember(q, made.id, request.server_user_id, decidedBy, now);
      return made.id;
    }
    const member = await q.query(
      "SELECT 1 FROM group_members WHERE group_id = $1 AND server_user_id = $2",
      [existing.id, request.server_user_id],
    );
    if (member.rows.length > 0) return existing.id;
  }
}

/**
 * Approves a pending request: the license starts now in `destination`. Run it inside a
 * transaction. Returns the group, or `undefined` when the request was no longer pending.
 */
export async function approveLicenseRequest(
  q: Queryable,
  request: LicenseRequest,
  destination: LicenseDestination,
  decidedBy: ServerUserId,
  now: number,
): Promise<GroupId | undefined> {
  if (!(await decideLicenseRequest(q, request.id, "approved", decidedBy, now))) return undefined;
  const groupId =
    destination.kind === "personal"
      ? await personalGroup(q, request, decidedBy, now)
      : destination.id;
  await assignLicense(q, {
    group_id: groupId,
    license_kind_id: request.license_kind_id,
    starts_at: now,
    granted_by: decidedBy,
    request_id: request.id,
  });
  return groupId;
}

import { BookUserId, Companion, randomId } from "@recipe-book/shared";
import { type } from "arktype";
import type { Queryable } from "../db/db.ts";
import { readRow, readRows } from "../db/rows.ts";
import {
  GroupId,
  GroupLicenseId,
  LicenseKindId,
  LicenseRequestId,
  type ServerUserId,
} from "../types/ids.ts";

/** A license a group holds (`ends_at` absent or later than now) or held. */
export const GroupLicense = Companion(
  "GroupLicense",
  type({
    id: GroupLicenseId.type,
    group_id: GroupId.type,
    group_name: "string",
    license_kind_id: LicenseKindId.type,
    kind_name: "string",
    starts_at: "number.epoch",
    ends_at: "number.epoch | null",
    granted_by_username: "string | null",
    request_id: LicenseRequestId.type.or(type.null),
  }),
);
export type GroupLicense = typeof GroupLicense.type.infer;

const SELECT_LICENSES = `SELECT l.id, l.group_id, g.name AS group_name, l.license_kind_id,
    k.name AS kind_name, l.starts_at, l.ends_at, u.username AS granted_by_username, l.request_id
  FROM group_licenses l
  JOIN groups g ON g.id = l.group_id
  JOIN license_kinds k ON k.id = l.license_kind_id
  LEFT JOIN server_users u ON u.id = l.granted_by`;

const ACTIVE = "l.starts_at <= $NOW AND (l.ends_at IS NULL OR l.ends_at > $NOW)";

/** Whether a license is running at `now`. */
export function isActiveLicense(
  license: { starts_at: number; ends_at: number | null },
  now: number,
): boolean {
  return license.starts_at <= now && (license.ends_at === null || license.ends_at > now);
}

/** Gives a group a license from `starts_at`, until `ends_at` (absent: until ended). */
export async function assignLicense(
  q: Queryable,
  license: {
    group_id: GroupId;
    license_kind_id: LicenseKindId;
    starts_at: number;
    ends_at?: number | undefined;
    granted_by?: ServerUserId | undefined;
    request_id?: LicenseRequestId | undefined;
  },
): Promise<GroupLicenseId> {
  const id = randomId(GroupLicenseId);
  await q.query(
    `INSERT INTO group_licenses (id, group_id, license_kind_id, starts_at, ends_at, granted_by, request_id)
     VALUES ($1, $2, $3, $4, $5, $6, $7)`,
    [
      id,
      license.group_id,
      license.license_kind_id,
      license.starts_at,
      license.ends_at ?? null,
      license.granted_by ?? null,
      license.request_id ?? null,
    ],
  );
  return id;
}

export async function getGroupLicense(
  q: Queryable,
  id: GroupLicenseId,
): Promise<GroupLicense | undefined> {
  const result = await q.query(`${SELECT_LICENSES} WHERE l.id = $1`, [id]);
  return readRow(GroupLicense, result.rows);
}

/** Ends a running license at `now`. False when it was not running. */
export async function endLicense(q: Queryable, id: GroupLicenseId, now: number): Promise<boolean> {
  const result = await q.query(
    "UPDATE group_licenses SET ends_at = $2 WHERE id = $1 AND (ends_at IS NULL OR ends_at > $2)",
    [id, now],
  );
  return result.affected === 1;
}

/** A group's licenses, past and present, newest first. */
export async function groupLicenses(q: Queryable, groupId: GroupId): Promise<GroupLicense[]> {
  const result = await q.query(
    `${SELECT_LICENSES} WHERE l.group_id = $1 ORDER BY l.starts_at DESC, l.id`,
    [groupId],
  );
  return readRows(GroupLicense, result.rows);
}

/** The licenses running at `now` for a server user, through every group they are in. */
export async function activeLicensesOf(
  q: Queryable,
  serverUserId: ServerUserId,
  now: number,
): Promise<GroupLicense[]> {
  const result = await q.query(
    `${SELECT_LICENSES}
     WHERE l.group_id IN (SELECT group_id FROM group_members WHERE server_user_id = $1)
       AND ${ACTIVE.replaceAll("$NOW", "$2")}
     ORDER BY g.name, l.starts_at`,
    [serverUserId, now],
  );
  return readRows(GroupLicense, result.rows);
}

const LicensedRow = Companion("LicensedRow", type({ book_user_id: BookUserId.type }));

/**
 * Which of `bookUserIds` are licensed at `now`: linked to a server user in a group with a running
 * license. For the "licensed" badge.
 */
export async function licensedBookUsers(
  q: Queryable,
  bookUserIds: readonly BookUserId[],
  now: number,
): Promise<Set<BookUserId>> {
  if (bookUserIds.length === 0) return new Set();
  const result = await q.query(
    `SELECT DISTINCT s.book_user_id FROM server_user_links s
     JOIN group_members m ON m.server_user_id = s.server_user_id
     JOIN group_licenses l ON l.group_id = m.group_id
     WHERE s.book_user_id = ANY($1::text[]) AND ${ACTIVE.replaceAll("$NOW", "$2")}`,
    [[...bookUserIds], now],
  );
  return new Set(readRows(LicensedRow, result.rows).map((row) => row.book_user_id));
}

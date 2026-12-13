import { Companion, randomId } from "@recipe-book/shared";
import { type } from "arktype";
import type { Queryable } from "../db/db.ts";
import { readRow, readRows } from "../db/rows.ts";
import { LicenseKindId } from "../types/ids.ts";

/** The kind seeded by the first migration: no limits at all. */
export const UNLIMITED_LICENSE_KIND = LicenseKindId.type.assert("---unlimited");

/** What a license allows. A `null` limit is no limit. */
export const LicenseKind = Companion(
  "LicenseKind",
  type({
    id: LicenseKindId.type,
    name: "string",
    description: "string",
    max_jobs_per_month: "number.integer | null",
    max_tokens_per_month: "number.integer | null",
    max_concurrent_jobs: "number.integer | null",
    created_at: "number.epoch",
    /** A retired kind can no longer be asked for or given; licenses of it keep running. */
    retired_at: "number.epoch | null",
  }),
);
export type LicenseKind = typeof LicenseKind.type.infer;

/** The editable part of a kind. */
export type LicenseKindFields = {
  name: string;
  description: string;
  max_jobs_per_month: number | null;
  max_tokens_per_month: number | null;
  max_concurrent_jobs: number | null;
};

const COLUMNS =
  "id, name, description, max_jobs_per_month, max_tokens_per_month, max_concurrent_jobs, created_at, retired_at";

export async function getLicenseKind(
  q: Queryable,
  id: LicenseKindId,
): Promise<LicenseKind | undefined> {
  const result = await q.query(`SELECT ${COLUMNS} FROM license_kinds WHERE id = $1`, [id]);
  return readRow(LicenseKind, result.rows);
}

/** Every kind by name; only those not retired unless `withRetired`. */
export async function listLicenseKinds(
  q: Queryable,
  options: { withRetired?: boolean } = {},
): Promise<LicenseKind[]> {
  const result = await q.query(
    `SELECT ${COLUMNS} FROM license_kinds ${options.withRetired === true ? "" : "WHERE retired_at IS NULL"} ORDER BY name`,
  );
  return readRows(LicenseKind, result.rows);
}

/** Makes a kind. Returns `undefined` when the name is taken. */
export async function createLicenseKind(
  q: Queryable,
  fields: LicenseKindFields,
  now: number,
): Promise<LicenseKind | undefined> {
  const result = await q.query(
    `INSERT INTO license_kinds (id, name, description, max_jobs_per_month, max_tokens_per_month, max_concurrent_jobs, created_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7) ON CONFLICT (name) DO NOTHING RETURNING ${COLUMNS}`,
    [
      randomId(LicenseKindId),
      fields.name,
      fields.description,
      fields.max_jobs_per_month,
      fields.max_tokens_per_month,
      fields.max_concurrent_jobs,
      now,
    ],
  );
  return readRow(LicenseKind, result.rows);
}

/** Changes a kind. Returns false when there is no such kind or the new name is taken. */
export async function updateLicenseKind(
  q: Queryable,
  id: LicenseKindId,
  fields: LicenseKindFields,
): Promise<boolean> {
  const taken = await q.query("SELECT id FROM license_kinds WHERE name = $1 AND id <> $2", [
    fields.name,
    id,
  ]);
  if (taken.rows.length > 0) return false;
  const result = await q.query(
    `UPDATE license_kinds SET name = $2, description = $3, max_jobs_per_month = $4,
       max_tokens_per_month = $5, max_concurrent_jobs = $6 WHERE id = $1`,
    [
      id,
      fields.name,
      fields.description,
      fields.max_jobs_per_month,
      fields.max_tokens_per_month,
      fields.max_concurrent_jobs,
    ],
  );
  return result.affected === 1;
}

/** Retires a kind (or brings it back, with `retiredAt` null). */
export async function setLicenseKindRetired(
  q: Queryable,
  id: LicenseKindId,
  retiredAt: number | null,
): Promise<boolean> {
  const result = await q.query("UPDATE license_kinds SET retired_at = $2 WHERE id = $1", [
    id,
    retiredAt,
  ]);
  return result.affected === 1;
}

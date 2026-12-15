import { randomBytes } from "@noble/hashes/utils.js";
import { Companion } from "@recipe-book/shared";
import { type } from "arktype";
import type { Queryable } from "../db/db.ts";
import { readRow } from "../db/rows.ts";
import { ServerUserId } from "../types/ids.ts";
import { hashToken } from "../web/sessions.ts";

/** How long a link code works. Short: it is typed by hand, so it is short too. */
export const LINK_CODE_TTL_MS = 15 * 60 * 1000;
/** Crockford's base 32: no I, L, O or U, so a code read aloud or copied by hand stays right. */
const ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
const CODE_LENGTH = 10;

/** Upper case, without spaces or dashes, with the letters people confuse read as digits. */
export function normalizeLinkCode(code: string): string {
  return code
    .toUpperCase()
    .replace(/[\s-]/g, "")
    .replace(/[OIL]/g, (char) => (char === "O" ? "0" : "1"));
}

function newLinkCode(): string {
  // 32 divides 256, so taking each byte modulo 32 is unbiased
  return Array.from(randomBytes(CODE_LENGTH), (byte) => ALPHABET[byte % 32]).join("");
}

/** Shows a code as two groups of five: `ABCDE-FGHJK`. */
export function formatLinkCode(code: string): string {
  return `${code.slice(0, 5)}-${code.slice(5)}`;
}

/**
 * Makes a one-time code that links another book user to `serverUserId`. Only its hash is kept.
 * `createdBy` is the book user or server user that asked for it, for the audit log.
 */
export async function createLinkCode(
  q: Queryable,
  serverUserId: ServerUserId,
  createdBy: string,
  now: number,
): Promise<string> {
  const code = newLinkCode();
  await q.query(
    "INSERT INTO link_codes (code_hash, server_user_id, created_by, created_at, expires_at) VALUES ($1, $2, $3, $4, $5)",
    [hashToken(code), serverUserId, createdBy, now, now + LINK_CODE_TTL_MS],
  );
  return code;
}

const LinkCodeRow = Companion(
  "LinkCodeRow",
  type({ server_user_id: ServerUserId.type, created_by: "string", expires_at: "number.epoch" }),
);

/**
 * What spending a code found: the server user it links to; `expired`, a real code past its time
 * (not a guess, so callers need not count it against the person); or `unknown`, a code that is
 * wrong, already used, or expired and since purged.
 */
export type LinkCodeRedemption =
  | { status: "redeemed"; server_user_id: ServerUserId; created_by: string }
  | { status: "expired" }
  | { status: "unknown" };

/** Spends a code. An expired code is spent too, so it is reported once. */
export async function redeemLinkCode(
  q: Queryable,
  code: string,
  now: number,
): Promise<LinkCodeRedemption> {
  const result = await q.query(
    "DELETE FROM link_codes WHERE code_hash = $1 RETURNING server_user_id, created_by, expires_at",
    [hashToken(normalizeLinkCode(code))],
  );
  const row = readRow(LinkCodeRow, result.rows);
  if (row === undefined) return { status: "unknown" };
  if (row.expires_at <= now) return { status: "expired" };
  return { status: "redeemed", server_user_id: row.server_user_id, created_by: row.created_by };
}

/** Forgets expired codes. */
export async function purgeExpiredLinkCodes(q: Queryable, now: number): Promise<void> {
  await q.query("DELETE FROM link_codes WHERE expires_at <= $1", [now]);
}

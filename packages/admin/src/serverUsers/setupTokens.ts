import { Companion } from "@recipe-book/shared";
import { type } from "arktype";
import type { Queryable } from "../db/db.ts";
import { readRow } from "../db/rows.ts";
import { ServerUserId } from "../types/ids.ts";
import { hashToken, newToken } from "../web/sessions.ts";

/** How long a setup link works. */
export const SETUP_TOKEN_TTL_MS = 7 * 24 * 60 * 60 * 1000;

const SetupTokenRow = Companion(
  "SetupTokenRow",
  type({ server_user_id: ServerUserId.type, expires_at: "number.epoch" }),
);

/**
 * Makes a one-time setup link token for a server user to set a password and enroll TOTP. Any
 * earlier token for them stops working.
 */
export async function createSetupToken(
  q: Queryable,
  serverUserId: ServerUserId,
  createdBy: ServerUserId,
  now: number,
): Promise<string> {
  await deleteSetupTokens(q, serverUserId);
  const token = newToken();
  await q.query(
    "INSERT INTO setup_tokens (token_hash, server_user_id, created_by, created_at, expires_at) VALUES ($1, $2, $3, $4, $5)",
    [hashToken(token), serverUserId, createdBy, now, now + SETUP_TOKEN_TTL_MS],
  );
  return token;
}

/** The server user a setup token is for, if it has not expired. */
export async function findSetupToken(
  q: Queryable,
  token: string,
  now: number,
): Promise<ServerUserId | undefined> {
  const result = await q.query(
    "SELECT server_user_id, expires_at FROM setup_tokens WHERE token_hash = $1 AND expires_at > $2",
    [hashToken(token), now],
  );
  return readRow(SetupTokenRow, result.rows)?.server_user_id;
}

export async function deleteSetupTokens(q: Queryable, serverUserId: ServerUserId): Promise<void> {
  await q.query("DELETE FROM setup_tokens WHERE server_user_id = $1", [serverUserId]);
}

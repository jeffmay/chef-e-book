import { sha256 } from "@noble/hashes/sha2.js";
import { randomBytes } from "@noble/hashes/utils.js";
import { Companion, toBase64Url } from "@recipe-book/shared";
import { type } from "arktype";
import type { AdminRequest, AdminResponse } from "./http.ts";
import type { Queryable } from "../db/db.ts";
import { readRow } from "../db/rows.ts";
import { ServerUserId } from "../types/ids.ts";

/** The console's session cookie. Only the token's hash is stored. */
export const SESSION_COOKIE = "chefe_admin";
/** How long a console session lasts. It is not extended: log in again after. */
export const SESSION_TTL_MS = 12 * 60 * 60 * 1000;
const TOKEN_BYTES = 32;

/** A random token for a cookie or link: 256 bits, base64url. */
export function newToken(): string {
  return toBase64Url(randomBytes(TOKEN_BYTES));
}

/** What the database keeps of a token: its SHA-256, so a copy of the database grants nothing. */
export function hashToken(token: string): string {
  return toBase64Url(sha256(new TextEncoder().encode(token)));
}

export type AdminSessionRow = typeof AdminSessionRow.type.infer;
const AdminSessionRow = Companion(
  "AdminSessionRow",
  type({ server_user_id: ServerUserId.type, csrf_token: "string", expires_at: "number.epoch" }),
);

/** Starts a session; returns the cookie's token and the CSRF token its forms carry. */
export async function startSession(
  q: Queryable,
  serverUserId: ServerUserId,
  ip: string | undefined,
  now: number,
): Promise<{ token: string; csrf: string }> {
  const token = newToken();
  const csrf = newToken();
  await q.query(
    "INSERT INTO admin_sessions (token_hash, server_user_id, csrf_token, created_at, expires_at, ip) VALUES ($1, $2, $3, $4, $5, $6)",
    [hashToken(token), serverUserId, csrf, now, now + SESSION_TTL_MS, ip ?? null],
  );
  return { token, csrf };
}

/** The session a token names, if it has not expired. */
export async function findSession(
  q: Queryable,
  token: string,
  now: number,
): Promise<AdminSessionRow | undefined> {
  const result = await q.query(
    "SELECT server_user_id, csrf_token, expires_at FROM admin_sessions WHERE token_hash = $1 AND expires_at > $2",
    [hashToken(token), now],
  );
  return readRow(AdminSessionRow, result.rows);
}

export async function endSession(q: Queryable, token: string): Promise<void> {
  await q.query("DELETE FROM admin_sessions WHERE token_hash = $1", [hashToken(token)]);
}

/** Forgets expired sessions. */
export async function purgeExpiredSessions(q: Queryable, now: number): Promise<void> {
  await q.query("DELETE FROM admin_sessions WHERE expires_at <= $1", [now]);
}

/**
 * One cookie from the request's `Cookie` header. A value that is not valid percent-encoding
 * (`%ZZ`) is treated as absent, so a mangled cookie sends its holder to the login page rather than
 * failing every request until it is cleared.
 */
export function readCookie(req: AdminRequest, name: string): string | undefined {
  for (const part of (req.headers.cookie ?? "").split(";")) {
    const [key, ...value] = part.trim().split("=");
    if (key !== name) continue;
    try {
      return decodeURIComponent(value.join("="));
    } catch {
      continue;
    }
  }
  return undefined;
}

/**
 * Sets the session cookie: `HttpOnly` (no script reads it), `Secure` (browsers accept it from
 * http://localhost too) and `SameSite=Strict` (never sent from another site).
 */
export function setSessionCookie(res: AdminResponse, token: string): void {
  res.cookie(SESSION_COOKIE, token, {
    httpOnly: true,
    secure: true,
    sameSite: "strict",
    path: "/",
    maxAge: SESSION_TTL_MS,
  });
}

export function clearSessionCookie(res: AdminResponse): void {
  res.clearCookie(SESSION_COOKIE, { httpOnly: true, secure: true, sameSite: "strict", path: "/" });
}

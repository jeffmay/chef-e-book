import type { Context } from "hono";
import { deleteCookie, setCookie } from "hono/cookie";
import type { CookieOptions } from "hono/utils/cookie";

/** The access token is ~4.6 KB, over what a browser keeps per cookie, so it is split in chunks. */
export const ACCESS_COOKIE = "chefe_at";
export const REFRESH_COOKIE = "chefe_rt";
const CHUNK_LENGTH = 3800;
const MAX_CHUNKS = 4;
/** The refresh cookie is only sent to the endpoints that use it. */
export const REFRESH_COOKIE_PATH = "/oauth";

export type CookieSameSite = "lax" | "strict" | "none";

export type CookieSettings = {
  same_site: CookieSameSite;
  /** `Secure`; browsers accept it on http://localhost too. */
  secure: boolean;
};

/** Reads the `Cookie` header into a map. Values are URI-decoded; malformed pairs are skipped. */
export function parseCookies(header: string | undefined): Map<string, string> {
  const cookies = new Map<string, string>();
  if (header === undefined) return cookies;
  for (const pair of header.split(";")) {
    const eq = pair.indexOf("=");
    if (eq < 0) continue;
    const name = pair.slice(0, eq).trim();
    if (name === "") continue;
    try {
      cookies.set(name, decodeURIComponent(pair.slice(eq + 1).trim()));
    } catch {
      // A value that is not valid percent-encoding is ignored.
    }
  }
  return cookies;
}

/** Browsers keep a cookie 400 days at most, and Hono refuses a longer `Max-Age`. */
const MAX_COOKIE_AGE_SECONDS = 400 * 24 * 60 * 60;

function options(settings: CookieSettings, maxAgeMs: number, path = "/"): CookieOptions {
  return {
    httpOnly: true,
    secure: settings.secure || settings.same_site === "none",
    sameSite: settings.same_site,
    path,
    maxAge: Math.min(Math.floor(maxAgeMs / 1000), MAX_COOKIE_AGE_SECONDS),
  };
}

/** What clears a cookie: Hono sends `Max-Age=0`, and the epoch `Expires` is for old clients. */
function clearOptions(settings: CookieSettings, path = "/"): CookieOptions {
  return { ...options(settings, 0, path), expires: new Date(0) };
}

/** Stores the access token as `chefe_at.0`, `chefe_at.1`, …, clearing any chunks left over. */
export function setAccessTokenCookies(
  c: Context,
  token: string,
  settings: CookieSettings,
  maxAgeMs: number,
): void {
  const chunks = Math.ceil(token.length / CHUNK_LENGTH);
  if (chunks > MAX_CHUNKS) throw new Error("The access token is too large for its cookies");
  for (let i = 0; i < MAX_CHUNKS; i++) {
    const name = `${ACCESS_COOKIE}.${i}`;
    if (i < chunks) {
      setCookie(
        c,
        name,
        token.slice(i * CHUNK_LENGTH, (i + 1) * CHUNK_LENGTH),
        options(settings, maxAgeMs),
      );
    } else {
      deleteCookie(c, name, clearOptions(settings));
    }
  }
}

/** The access token from its cookie chunks, or `undefined` when there is none. */
export function readAccessTokenCookie(cookieHeader: string | undefined): string | undefined {
  const cookies = parseCookies(cookieHeader);
  let token = "";
  for (let i = 0; i < MAX_CHUNKS; i++) {
    const chunk = cookies.get(`${ACCESS_COOKIE}.${i}`);
    if (chunk === undefined) break;
    token += chunk;
  }
  return token === "" ? undefined : token;
}

export function setRefreshTokenCookie(
  c: Context,
  token: string,
  settings: CookieSettings,
  maxAgeMs: number,
): void {
  setCookie(c, REFRESH_COOKIE, token, options(settings, maxAgeMs, REFRESH_COOKIE_PATH));
}

export function readRefreshTokenCookie(cookieHeader: string | undefined): string | undefined {
  return parseCookies(cookieHeader).get(REFRESH_COOKIE);
}

export function clearAuthCookies(c: Context, settings: CookieSettings): void {
  for (let i = 0; i < MAX_CHUNKS; i++) {
    deleteCookie(c, `${ACCESS_COOKIE}.${i}`, clearOptions(settings));
  }
  deleteCookie(c, REFRESH_COOKIE, clearOptions(settings, REFRESH_COOKIE_PATH));
}

import type { Request, Response } from "express";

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

function options(settings: CookieSettings, maxAgeMs: number, path = "/") {
  return {
    httpOnly: true,
    secure: settings.secure || settings.same_site === "none",
    sameSite: settings.same_site,
    path,
    maxAge: maxAgeMs,
  };
}

/** Stores the access token as `chefe_at.0`, `chefe_at.1`, …, clearing any chunks left over. */
export function setAccessTokenCookies(
  res: Response,
  token: string,
  settings: CookieSettings,
  maxAgeMs: number,
): void {
  const chunks = Math.ceil(token.length / CHUNK_LENGTH);
  if (chunks > MAX_CHUNKS) throw new Error("The access token is too large for its cookies");
  for (let i = 0; i < MAX_CHUNKS; i++) {
    const name = `${ACCESS_COOKIE}.${i}`;
    if (i < chunks) {
      res.cookie(
        name,
        token.slice(i * CHUNK_LENGTH, (i + 1) * CHUNK_LENGTH),
        options(settings, maxAgeMs),
      );
    } else {
      res.clearCookie(name, options(settings, 0));
    }
  }
}

/** The access token from its cookie chunks, or `undefined` when there is none. */
export function readAccessTokenCookie(req: Request): string | undefined {
  const cookies = parseCookies(req.headers.cookie);
  let token = "";
  for (let i = 0; i < MAX_CHUNKS; i++) {
    const chunk = cookies.get(`${ACCESS_COOKIE}.${i}`);
    if (chunk === undefined) break;
    token += chunk;
  }
  return token === "" ? undefined : token;
}

export function setRefreshTokenCookie(
  res: Response,
  token: string,
  settings: CookieSettings,
  maxAgeMs: number,
): void {
  res.cookie(REFRESH_COOKIE, token, options(settings, maxAgeMs, REFRESH_COOKIE_PATH));
}

export function readRefreshTokenCookie(req: Request): string | undefined {
  return parseCookies(req.headers.cookie).get(REFRESH_COOKIE);
}

export function clearAuthCookies(res: Response, settings: CookieSettings): void {
  for (let i = 0; i < MAX_CHUNKS; i++) {
    res.clearCookie(`${ACCESS_COOKIE}.${i}`, options(settings, 0));
  }
  res.clearCookie(REFRESH_COOKIE, options(settings, 0, REFRESH_COOKIE_PATH));
}

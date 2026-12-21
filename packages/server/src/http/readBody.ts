import type { Context } from "hono";

/** The most a request body may hold, as Express's JSON parser was set to. */
export const MAX_BODY_BYTES = 10 * 1024 * 1024;

export type BodyResult = { ok: true; body: unknown } | { ok: false; error: string };

/**
 * Reads a request body the way the Express parsers did: `application/json` as JSON and
 * `application/x-www-form-urlencoded` as an object of strings. A request with another type, or no
 * body, has `body: undefined`; JSON that does not parse is an error. Callers check the result
 * against their schema, and the size is limited by `bodyLimit` on the route.
 */
export async function readBody(c: Context): Promise<BodyResult> {
  const type = c.req.header("Content-Type")?.split(";")[0]?.trim().toLowerCase();
  if (type === "application/json") {
    const text = await c.req.text();
    if (text.trim() === "") return { ok: true, body: undefined };
    try {
      const parsed: unknown = JSON.parse(text);
      return { ok: true, body: parsed };
    } catch {
      return { ok: false, error: "The request body is not valid JSON." };
    }
  }
  if (type === "application/x-www-form-urlencoded") {
    return { ok: true, body: Object.fromEntries(new URLSearchParams(await c.req.text())) };
  }
  return { ok: true, body: undefined };
}

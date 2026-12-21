import type { Context } from "hono";

/** The most a request body may hold, as Express's JSON parser was set to. */
export const MAX_BODY_BYTES = 10 * 1024 * 1024;

export type BodyResult =
  { ok: true; body: unknown } | { ok: false; status: 400 | 413; error: string };

const TOO_LARGE: BodyResult = { ok: false, status: 413, error: "The request body is too large." };

/**
 * The body as text, or `undefined` when it is over `MAX_BODY_BYTES`. A declared length is checked
 * first, and a body that does not declare one is read in pieces and dropped at the limit, so a big
 * upload never sits in memory. (Hono's `bodyLimit` wraps the request in a native `Request`, which
 * the Node adapter's own requests cannot be.)
 */
async function readLimitedText(c: Context): Promise<string | undefined> {
  const declared = Number(c.req.header("Content-Length"));
  if (declared > MAX_BODY_BYTES) return undefined;
  const stream = c.req.raw.body;
  if (stream === null) return "";
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_BODY_BYTES) {
      await reader.cancel();
      return undefined;
    }
    chunks.push(value);
  }
  const whole = new Uint8Array(size);
  let at = 0;
  for (const chunk of chunks) {
    whole.set(chunk, at);
    at += chunk.byteLength;
  }
  return new TextDecoder().decode(whole);
}

/**
 * Reads a request body the way the Express parsers did: `application/json` as JSON and
 * `application/x-www-form-urlencoded` as an object of strings. A request with another type, or no
 * body, has `body: undefined`; JSON that does not parse is a 400 and a body over `MAX_BODY_BYTES` a
 * 413. Callers check the result against their schema.
 */
export async function readBody(c: Context): Promise<BodyResult> {
  const type = c.req.header("Content-Type")?.split(";")[0]?.trim().toLowerCase();
  if (type === "application/json") {
    const text = await readLimitedText(c);
    if (text === undefined) return TOO_LARGE;
    if (text.trim() === "") return { ok: true, body: undefined };
    try {
      const parsed: unknown = JSON.parse(text);
      return { ok: true, body: parsed };
    } catch {
      return { ok: false, status: 400, error: "The request body is not valid JSON." };
    }
  }
  if (type === "application/x-www-form-urlencoded") {
    const text = await readLimitedText(c);
    if (text === undefined) return TOO_LARGE;
    return { ok: true, body: Object.fromEntries(new URLSearchParams(text)) };
  }
  return { ok: true, body: undefined };
}

import { hmac } from "@noble/hashes/hmac.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { type } from "arktype";

/**
 * The nudge: how the server tells an idle AI worker there is work, so the worker need not keep
 * asking (`docs/ai-worker.md`). The server POSTs to the address the admin console holds for the
 * worker, signed with the hash of the worker's secret, which both sides have and nobody else sees.
 * A nudge carries nothing: all it can make a worker do is ask its own server for work. The worker
 * answers with what a heartbeat would say (`HeartbeatRequest`), which tells the server it is up.
 */
export const NUDGE_HEADER = "x-chefe-nudge";

/** How far a nudge's time may be from the worker's clock. */
export const NUDGE_MAX_AGE_MS = 5 * 60_000;

/**
 * Where a worker takes nudges: an `https://` address, since it is reached over the internet, or
 * `http://` on this machine for trying it out.
 */
export const NudgeUrl = type("string.url").narrow((text, ctx) => {
  const url = URL.parse(text);
  const local = url !== null && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  return url?.protocol === "https:" || (url?.protocol === "http:" && local)
    ? true
    : ctx.mustBe("an https:// address (http:// is allowed for localhost only)");
});

/** The signing key of a worker's nudges: SHA-256 of its secret, which is what the server stores. */
export function nudgeKey(secret: string): Uint8Array {
  return sha256(new TextEncoder().encode(secret));
}

function mac(key: Uint8Array, time: number): string {
  const bytes = hmac(sha256, key, new TextEncoder().encode(`chefe-nudge.${time}`));
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

/** The `x-chefe-nudge` header for a nudge sent at `time`. */
export function signNudge(key: Uint8Array, time: number): string {
  return `t=${time},v1=${mac(key, time)}`;
}

/** Whether `header` was signed with `key`, at a time near `now`. */
export function verifyNudge(header: string, key: Uint8Array, now: number): boolean {
  const parts = /^t=(\d{1,16}),v1=([0-9a-f]{64})$/.exec(header);
  const time = Number(parts?.[1]);
  const given = parts?.[2];
  if (given === undefined || Math.abs(now - time) > NUDGE_MAX_AGE_MS) return false;
  const expected = mac(key, time);
  // Every character is compared, so the time taken says nothing about how much matched
  let different = 0;
  for (let i = 0; i < expected.length; i++) {
    different |= expected.charCodeAt(i) ^ given.charCodeAt(i);
  }
  return different === 0;
}

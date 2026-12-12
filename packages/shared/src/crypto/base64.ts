import { type } from "arktype";
import { Companion } from "../types/companion.ts";

/**
 * `btoa` works on "binary strings"; build one in chunks, because each chunk is spread into a call's
 * arguments and some engines allow far fewer than the usual ~65k.
 */
function bytesToBinary(bytes: Uint8Array): string {
  let binary = "";
  const chunk = 0x2000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return binary;
}

function binaryToBytes(binary: string): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

/** Standard base64 without `=` padding, as PHC password-hash strings use it. */
export function toBase64NoPad(bytes: Uint8Array): string {
  return btoa(bytesToBinary(bytes)).replace(/=+$/, "");
}

/** Standard base64 with `=` padding, as JSON APIs (and `string.base64`) expect it. */
export function toBase64(bytes: Uint8Array): string {
  return btoa(bytesToBinary(bytes));
}

/** Reads standard base64, with or without padding. Throws on anything else. */
export function fromBase64NoPad(text: string): Uint8Array<ArrayBuffer> {
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(text)) {
    throw new Error("Not base64");
  }
  return binaryToBytes(atob(text.replace(/=+$/, "")));
}

/** Base64url without padding (RFC 4648 §5), as JOSE and WebAuthn use it. */
export function toBase64Url(bytes: Uint8Array): string {
  return toBase64NoPad(bytes).replace(/\+/g, "-").replace(/\//g, "_");
}

/** Reads base64url without padding (`""` is zero bytes). Throws on anything else. */
export function fromBase64Url(text: string): Uint8Array<ArrayBuffer> {
  if (!/^[A-Za-z0-9_-]*$/.test(text) || text.length % 4 === 1) {
    throw new Error("Not base64url");
  }
  return binaryToBytes(atob(text.replace(/-/g, "+").replace(/_/g, "/")));
}

/**
 * A non-empty base64url string. Empty is valid base64url, but every value stored with this type
 * (keys, signatures, ids) has at least one byte, so an empty one is refused.
 */
export const Base64Url = Companion(
  "Base64Url",
  type(/^[A-Za-z0-9_-]+$/).narrow(
    (s, ctx) => s.length % 4 !== 1 || ctx.mustBe("a whole number of base64url bytes"),
  ),
);
export type Base64Url = typeof Base64Url.type.infer;

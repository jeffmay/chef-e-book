import { sha256 } from "@noble/hashes/sha2.js";
import { toBase64Url } from "@recipe-book/shared";

/**
 * A storage key for a value that may hold characters storage keys cannot (a username's `.`, a
 * credential id) or that must not be stored as is (a refresh token): a prefix and its SHA-256.
 */
export function hashedKey(prefix: string, value: string): string {
  return `${prefix}-${toBase64Url(sha256(new TextEncoder().encode(value)))}`;
}

export async function loadJson(
  store: { load(key: string): Promise<Uint8Array | null> },
  key: string,
): Promise<unknown> {
  const bytes = await store.load(key);
  return bytes === null ? undefined : JSON.parse(new TextDecoder().decode(bytes));
}

export async function saveJson(
  store: { save(key: string, data: Uint8Array): Promise<void> },
  key: string,
  value: unknown,
): Promise<void> {
  await store.save(key, new TextEncoder().encode(JSON.stringify(value)));
}

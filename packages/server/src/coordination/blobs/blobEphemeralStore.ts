import { hashedKey } from "../../auth/storeKeys.ts";
import type { Codec } from "../codec.ts";
import type { EphemeralStore } from "../ephemeralStore.ts";
import type { VersionedStore } from "./versionedStore.ts";

/** What an entry holds: the encoded value and when it stops being readable. A taken one has no value. */
type Entry = { expires_at: number; value: string | null };

/**
 * An `EphemeralStore` that every instance sharing the `VersionedStore` sees. A value is stored with
 * its expiry; `take` wins by overwriting the entry with a tombstone, conditional on the version it
 * read, so of several racing takers (on any instances) exactly one succeeds and the value is never
 * readable again. A taker that loses answers `undefined`, as if the value were already gone.
 *
 * Keys are hashed, so a secret (an authorization code) is never a blob's name. Expired and taken
 * entries stay as small tombstones until overwritten or swept; nothing reads them as values.
 */
export class BlobEphemeralStore<T> implements EphemeralStore<T> {
  readonly #store: VersionedStore;
  readonly #namespace: string;
  readonly #codec: Codec<T>;
  readonly #now: () => number;

  constructor(store: VersionedStore, namespace: string, codec: Codec<T>, now: () => number) {
    this.#store = store;
    this.#namespace = namespace;
    this.#codec = codec;
    this.#now = now;
  }

  #keyOf(key: string): string {
    return hashedKey(`eph-${this.#namespace}`, key);
  }

  async put(key: string, value: T, ttlMs: number): Promise<void> {
    const entry: Entry = { expires_at: this.#now() + ttlMs, value: this.#codec.encode(value) };
    await this.#store.save(this.#keyOf(key), JSON.stringify(entry));
  }

  async peek(key: string): Promise<T | undefined> {
    const found = await this.#store.load(this.#keyOf(key));
    return found === undefined ? undefined : this.#live(found.value);
  }

  async take(key: string): Promise<T | undefined> {
    const storeKey = this.#keyOf(key);
    const found = await this.#store.load(storeKey);
    if (found === undefined) return undefined;
    const value = this.#live(found.value);
    if (value === undefined) return undefined;
    const tombstone: Entry = { expires_at: 0, value: null };
    const won = await this.#store.saveIfVersion(storeKey, JSON.stringify(tombstone), found.version);
    return won === undefined ? undefined : value;
  }

  #live(raw: string): T | undefined {
    const entry = readEntry(raw);
    if (entry === undefined || entry.value === null || entry.expires_at <= this.#now()) {
      return undefined;
    }
    return this.#codec.decode(entry.value);
  }
}

function readEntry(raw: string): Entry | undefined {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (
      typeof parsed === "object" &&
      parsed !== null &&
      "expires_at" in parsed &&
      "value" in parsed &&
      typeof parsed.expires_at === "number" &&
      (typeof parsed.value === "string" || parsed.value === null)
    ) {
      return { expires_at: parsed.expires_at, value: parsed.value };
    }
  } catch {
    // Unreadable entries are absent
  }
  return undefined;
}

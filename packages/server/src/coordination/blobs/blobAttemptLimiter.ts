import type { AttemptLimiter, AttemptLimiterOptions } from "@recipe-book/admin/attemptLimiter";
import { hashedKey } from "../../auth/storeKeys.ts";
import type { VersionedStore } from "./versionedStore.ts";

/** How many times a failure is recorded again after losing a race, before it is given up. */
const MAX_RECORD_TRIES = 5;

/**
 * An `AttemptLimiter` whose counts every instance sharing the `VersionedStore` sees. A key's
 * failures are a list of times, appended by compare-and-swap and read again when another instance
 * got in first. It is best effort: after `MAX_RECORD_TRIES` lost races a failure is dropped (a
 * limiter that errors would turn a wrong code into a server error), so under heavy contention a
 * key may be allowed a few attempts more than `max`.
 */
export class BlobAttemptLimiter implements AttemptLimiter {
  readonly #store: VersionedStore;
  readonly #namespace: string;
  readonly #max: number;
  readonly #windowMs: number;
  readonly #now: () => number;

  constructor(
    store: VersionedStore,
    namespace: string,
    options: AttemptLimiterOptions & { now: () => number },
  ) {
    this.#store = store;
    this.#namespace = namespace;
    this.#max = options.max;
    this.#windowMs = options.windowMs;
    this.#now = options.now;
  }

  #keyOf(key: string): string {
    return hashedKey(`limit-${this.#namespace}`, key);
  }

  #recent(raw: string | undefined): number[] {
    if (raw === undefined) return [];
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      return [];
    }
    if (!Array.isArray(parsed)) return [];
    const since = this.#now() - this.#windowMs;
    return parsed.filter((at): at is number => typeof at === "number" && at > since);
  }

  async blocked(key: string): Promise<boolean> {
    const found = await this.#store.load(this.#keyOf(key));
    return this.#recent(found?.value).length >= this.#max;
  }

  async fail(key: string): Promise<void> {
    const storeKey = this.#keyOf(key);
    for (let tries = 0; tries < MAX_RECORD_TRIES; tries++) {
      const found = await this.#store.load(storeKey);
      const next = JSON.stringify([...this.#recent(found?.value), this.#now()]);
      const won =
        found === undefined
          ? await this.#store.saveIfAbsent(storeKey, next)
          : await this.#store.saveIfVersion(storeKey, next, found.version);
      if (won !== undefined) return;
    }
  }

  async reset(key: string): Promise<void> {
    await this.#store.save(this.#keyOf(key), "[]");
  }
}

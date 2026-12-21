import { hashedKey } from "../../auth/storeKeys.ts";
import { MemoryKeyedLock, type KeyedLock } from "../keyedLock.ts";
import type { VersionedStore } from "./versionedStore.ts";

export class LockTimeoutError extends Error {
  constructor(key: string, waitedMs: number) {
    super(`Gave up waiting ${waitedMs} ms for the lock on "${key}".`);
    this.name = "LockTimeoutError";
  }
}

export type BlobKeyedLockOptions = {
  now?: () => number;
  /** How long a lease lasts without being renewed. A crashed holder frees its key after this. */
  ttlMs?: number;
  /** How long a waiter sleeps between looks at a lease, before jitter. */
  pollMs?: number;
  /** How long a waiter waits before giving up with a `LockTimeoutError`. */
  acquireTimeoutMs?: number;
  sleep?: (ms: number) => Promise<void>;
  /** For tests: a fixed jitter, 0 to 1. */
  random?: () => number;
};

/** What a lease holds; released ones have `expires_at: 0`. */
type Lease = { owner: string; expires_at: number };

const DEFAULTS = { ttlMs: 30_000, pollMs: 50, acquireTimeoutMs: 60_000 } as const;

/**
 * A `KeyedLock` that instances sharing a `VersionedStore` all see. Work in one process is queued
 * in memory first (so it runs in the order asked, and only one waiter per key polls the store);
 * the winner takes a lease in the store:
 *
 * - the lease is created with `saveIfAbsent`, or taken over with `saveIfVersion` when it has
 *   expired or was released, so of several instances exactly one wins;
 * - it lasts `ttlMs` and is renewed while the work runs, so a crashed instance frees its key;
 * - it is released by overwriting it with an expired lease, only if its version is still ours.
 *
 * A lease is a lock only as far as clocks agree: an instance whose clock runs ahead of another's
 * by more than the renewal margin can take a lease early. Work that must never overlap should also
 * be safe to repeat (clients send whole books, and the three places that truly need atomicity use
 * compare-and-swap instead).
 */
export class BlobKeyedLock implements KeyedLock {
  readonly #local = new MemoryKeyedLock();
  readonly #store: VersionedStore;
  readonly #namespace: string;
  readonly #owner = crypto.randomUUID();
  readonly #now: () => number;
  readonly #ttlMs: number;
  readonly #pollMs: number;
  readonly #acquireTimeoutMs: number;
  readonly #sleep: (ms: number) => Promise<void>;
  readonly #random: () => number;

  constructor(store: VersionedStore, namespace: string, options: BlobKeyedLockOptions = {}) {
    this.#store = store;
    this.#namespace = namespace;
    this.#now = options.now ?? Date.now;
    this.#ttlMs = options.ttlMs ?? DEFAULTS.ttlMs;
    this.#pollMs = options.pollMs ?? DEFAULTS.pollMs;
    this.#acquireTimeoutMs = options.acquireTimeoutMs ?? DEFAULTS.acquireTimeoutMs;
    this.#sleep = options.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
    this.#random = options.random ?? Math.random;
  }

  run<T>(key: string, work: () => Promise<T>): Promise<T> {
    return this.#local.run(key, async () => {
      const storeKey = hashedKey(`lock-${this.#namespace}`, key);
      const held = await this.#acquire(key, storeKey);
      try {
        return await work();
      } finally {
        await held.release();
      }
    });
  }

  #lease(): string {
    return JSON.stringify({
      owner: this.#owner,
      expires_at: this.#now() + this.#ttlMs,
    } satisfies Lease);
  }

  async #acquire(key: string, storeKey: string) {
    const deadline = this.#now() + this.#acquireTimeoutMs;
    for (;;) {
      let version = await this.#store.saveIfAbsent(storeKey, this.#lease());
      if (version === undefined) {
        const current = await this.#store.load(storeKey);
        // Gone since we looked: try to create it again at once
        if (current === undefined) continue;
        const lease = readLease(current.value);
        if (lease === undefined || lease.expires_at <= this.#now()) {
          version = await this.#store.saveIfVersion(storeKey, this.#lease(), current.version);
        }
      }
      if (version !== undefined) return this.#hold(storeKey, version);
      if (this.#now() >= deadline) throw new LockTimeoutError(key, this.#acquireTimeoutMs);
      await this.#sleep(this.#pollMs * (0.5 + this.#random()));
    }
  }

  /** Renews the lease while work runs, and releases it afterwards if it is still ours. */
  #hold(storeKey: string, first: string) {
    let version = first;
    let lost = false;
    let renewing: Promise<void> = Promise.resolve();
    const renew = () => {
      renewing = (async () => {
        try {
          const next = await this.#store.saveIfVersion(storeKey, this.#lease(), version);
          if (next === undefined) {
            lost = true;
            console.warn(`The lock "${storeKey}" was taken over while its work still ran.`);
          } else {
            version = next;
          }
        } catch (error) {
          // A failed renewal is tried again at the next beat, until the lease runs out
          console.warn(`Could not renew the lock "${storeKey}":`, error);
        }
      })();
    };
    const timer = setInterval(renew, Math.max(1, this.#ttlMs / 3));
    timer.unref();
    return {
      release: async () => {
        clearInterval(timer);
        await renewing;
        if (lost) return;
        const released: Lease = { owner: this.#owner, expires_at: 0 };
        try {
          await this.#store.saveIfVersion(storeKey, JSON.stringify(released), version);
        } catch (error) {
          // The lease runs out by itself; work's own result must not be hidden by this
          console.warn(`Could not release the lock "${storeKey}":`, error);
        }
      },
    };
  }
}

function readLease(raw: string): Lease | undefined {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (
      typeof parsed === "object" &&
      parsed !== null &&
      "owner" in parsed &&
      "expires_at" in parsed &&
      typeof parsed.owner === "string" &&
      typeof parsed.expires_at === "number"
    ) {
      return { owner: parsed.owner, expires_at: parsed.expires_at };
    }
  } catch {
    // An unreadable lease counts as expired
  }
  return undefined;
}

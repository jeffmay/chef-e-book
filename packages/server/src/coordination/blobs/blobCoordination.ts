import type { AttemptLimiter } from "@recipe-book/admin/attemptLimiter";
import type { Codec } from "../codec.ts";
import { castStore, type Coordination } from "../coordination.ts";
import type { EphemeralStore } from "../ephemeralStore.ts";
import type { KeyedLock } from "../keyedLock.ts";
import { BlobAttemptLimiter } from "./blobAttemptLimiter.ts";
import { BlobEphemeralStore } from "./blobEphemeralStore.ts";
import { BlobKeyedLock, type BlobKeyedLockOptions } from "./blobKeyedLock.ts";
import type { VersionedStore } from "./versionedStore.ts";

export type BlobCoordinationOptions = {
  now?: () => number;
  /** Lease timings (`BlobKeyedLock`), mostly for tests. */
  lock?: Omit<BlobKeyedLockOptions, "now">;
};

/**
 * `Coordination` for several instances (or functions) that share a `VersionedStore`: leases for
 * locks, tombstoned entries for single-use values, compare-and-swap lists for attempt limits. Asking
 * twice for a namespace gives the same object, as with `createMemoryCoordination`.
 */
export function createBlobCoordination(
  store: VersionedStore,
  options: BlobCoordinationOptions = {},
): Coordination {
  const now = options.now ?? Date.now;
  const locks = new Map<string, KeyedLock>();
  const stores = new Map<string, { codec: Codec<unknown>; store: EphemeralStore<unknown> }>();
  const limiters = new Map<string, AttemptLimiter>();
  return {
    locks(namespace) {
      let lock = locks.get(namespace);
      if (lock === undefined) {
        lock = new BlobKeyedLock(store, namespace, { now, ...options.lock });
        locks.set(namespace, lock);
      }
      return lock;
    },
    ephemeral<T>(namespace: string, codec: Codec<T>): EphemeralStore<T> {
      const existing = stores.get(namespace);
      if (existing === undefined) {
        const created = new BlobEphemeralStore<T>(store, namespace, codec, now);
        stores.set(namespace, { codec, store: created });
        return created;
      }
      if (existing.codec !== codec) {
        throw new Error(`Ephemeral namespace "${namespace}" is already used with another codec.`);
      }
      return castStore(existing.store, codec);
    },
    limiter(namespace, limiterOptions) {
      let limiter = limiters.get(namespace);
      if (limiter === undefined) {
        limiter = new BlobAttemptLimiter(store, namespace, { now, ...limiterOptions });
        limiters.set(namespace, limiter);
      }
      return limiter;
    },
  };
}

// The one file of the admin package it needs, not its barrel (which loads Postgres and Express), so
// code that must stay small, like the edge's sync function, can use the memory coordination
import {
  type AttemptLimiter,
  type AttemptLimiterOptions,
  MemoryAttemptLimiter,
} from "@recipe-book/admin/attemptLimiter";
import type { Codec } from "./codec.ts";
import { MemoryEphemeralStore, type EphemeralStore } from "./ephemeralStore.ts";
import { MemoryKeyedLock, type KeyedLock } from "./keyedLock.ts";

/**
 * The state several server instances must share, behind one object: locks, short-lived single-use
 * values and attempt limits. Each is asked for by namespace, so two uses never share keys (they
 * did not before either: each class owned its own mutex).
 *
 * Today's namespaces: locks `users`, `device-requests`, `books`; ephemeral `auth-codes`, `registrations`, `logins`; limiters
 * `console-login-username`, `console-login-address`, `link-codes`, `contact-code-sends`.
 */
export type Coordination = {
  locks(namespace: string): KeyedLock;
  /** The codec is how a shared store writes the value; an in-process store ignores it. */
  ephemeral<T>(namespace: string, codec: Codec<T>): EphemeralStore<T>;
  limiter(namespace: string, options: AttemptLimiterOptions): AttemptLimiter;
};

/**
 * Everything in this process's memory: right for one instance, and what the server used before
 * these seams existed. Asking twice for a namespace gives the same lock, store or limiter.
 */
export function createMemoryCoordination(now: () => number = Date.now): Coordination {
  const locks = new Map<string, KeyedLock>();
  const stores = new Map<string, { codec: Codec<unknown>; store: EphemeralStore<unknown> }>();
  const limiters = new Map<string, AttemptLimiter>();
  return {
    locks(namespace) {
      let lock = locks.get(namespace);
      if (lock === undefined) {
        lock = new MemoryKeyedLock();
        locks.set(namespace, lock);
      }
      return lock;
    },
    ephemeral<T>(namespace: string, codec: Codec<T>): EphemeralStore<T> {
      const existing = stores.get(namespace);
      if (existing === undefined) {
        const store = new MemoryEphemeralStore<T>(now);
        stores.set(namespace, { codec, store });
        return store;
      }
      // A namespace holds one kind of value, which its codec names
      if (existing.codec !== codec) {
        throw new Error(`Ephemeral namespace "${namespace}" is already used with another codec.`);
      }
      return castStore(existing.store, codec);
    },
    limiter(namespace, options) {
      let limiter = limiters.get(namespace);
      if (limiter === undefined) {
        limiter = new MemoryAttemptLimiter({ now, ...options });
        limiters.set(namespace, limiter);
      }
      return limiter;
    },
  };
}

/** Narrows a namespace's store to its value type, which `ephemeral` has checked by its codec. */
export function castStore<T>(store: EphemeralStore<unknown>, _codec: Codec<T>): EphemeralStore<T> {
  return store as EphemeralStore<T>;
}

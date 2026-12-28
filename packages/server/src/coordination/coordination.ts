import {
  type AttemptLimiter,
  type AttemptLimiterOptions,
  MemoryAttemptLimiter,
} from "@recipe-book/admin";
import type { Codec } from "./codec.ts";
import { MemoryEphemeralStore, type EphemeralStore } from "./ephemeralStore.ts";
import { MemoryKeyedLock, type KeyedLock } from "./keyedLock.ts";

/**
 * The state several server instances must share, behind one object: locks, short-lived single-use
 * values and attempt limits. Each is asked for by namespace, so two uses never share keys (they
 * did not before either: each class owned its own mutex).
 *
 * Today's namespaces: locks `users`, `device-requests`, `refresh-tokens`, `books`,
 * `book-access-index`; ephemeral `auth-codes`, `registrations`, `logins`; limiters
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
    ephemeral: namespacedStores(() => new MemoryEphemeralStore(now)),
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

type Namespace<T> = { codec: Codec<T>; store: EphemeralStore<T> };

/** A namespace holds one kind of value, which its codec names: the same codec, the same type. */
function holdsCodec<T>(held: Namespace<unknown>, codec: Codec<T>): held is Namespace<T> {
  return held.codec === codec;
}

/**
 * `Coordination.ephemeral` for any implementation: `create` makes a namespace's store the first time
 * it is asked for, and the same store is given from then on, to the same codec only.
 */
export function namespacedStores(
  create: <T>(namespace: string, codec: Codec<T>) => EphemeralStore<T>,
): Coordination["ephemeral"] {
  const namespaces = new Map<string, Namespace<unknown>>();
  return <T>(namespace: string, codec: Codec<T>): EphemeralStore<T> => {
    const held = namespaces.get(namespace);
    if (held === undefined) {
      const store = create(namespace, codec);
      namespaces.set(namespace, { codec, store });
      return store;
    }
    if (!holdsCodec(held, codec)) {
      throw new Error(`Ephemeral namespace "${namespace}" is already used with another codec.`);
    }
    return held.store;
  };
}

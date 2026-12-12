import {
  Base64Url,
  Companion,
  DEVICE_KEY_SEED_BYTES,
  DeviceId,
  fromBase64Url,
  toBase64Url,
  UserId,
} from "@recipe-book/shared";
import { type } from "arktype";

/**
 * The IndexedDB database that holds each user's device key seed on this device. It is never synced
 * and never leaves the device: the seed is what lets this device sign the user's account changes.
 * Like books, it is not encrypted at rest (a device is a trust boundary; see `docs/auth-plan.md`).
 */
export const DEVICE_KEY_DATABASE = "chefe-device-keys" as const;
const STORE = "keys";

/** One user's key on this device, as stored. The seed is base64url, so it reads back in any realm. */
const StoredDeviceKey = Companion(
  "StoredDeviceKey",
  type({
    user_id: UserId.type,
    device_id: DeviceId.type,
    seed: Base64Url.type,
  }),
);

export type DeviceKeySeed = {
  device_id: DeviceId;
  seed: Uint8Array;
};

function request<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error("IndexedDB request failed"));
  });
}

function openDatabase(factory: IDBFactory): Promise<IDBDatabase> {
  const req = factory.open(DEVICE_KEY_DATABASE, 1);
  req.onupgradeneeded = () => {
    req.result.createObjectStore(STORE, { keyPath: "user_id" });
  };
  return request(req);
}

/** Runs one request in its own transaction and waits for the transaction to commit. */
async function withStore<T>(
  factory: IDBFactory,
  mode: "readonly" | "readwrite",
  run: (store: IDBObjectStore) => IDBRequest<T>,
): Promise<T> {
  const db = await openDatabase(factory);
  try {
    const tx = db.transaction(STORE, mode);
    const done = new Promise<void>((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error("IndexedDB transaction failed"));
      tx.onabort = () => reject(tx.error ?? new Error("IndexedDB transaction aborted"));
    });
    const result = await request(run(tx.objectStore(STORE)));
    await done;
    return result;
  } finally {
    db.close();
  }
}

/** Stores a user's device key seed, replacing any earlier one. */
export async function saveDeviceKey(
  userId: UserId,
  key: Readonly<DeviceKeySeed>,
  factory: IDBFactory = indexedDB,
): Promise<void> {
  if (key.seed.length !== DEVICE_KEY_SEED_BYTES) {
    throw new Error(`A device key seed is ${DEVICE_KEY_SEED_BYTES} bytes, not ${key.seed.length}.`);
  }
  const value = StoredDeviceKey.type.assert({
    user_id: userId,
    device_id: key.device_id,
    seed: toBase64Url(key.seed),
  });
  await withStore(factory, "readwrite", (store) => store.put(value));
}

/**
 * A user's device key seed on this device, or `undefined` when there is none (or what is stored
 * cannot be read: a seed of the wrong length or shape is never used).
 */
export async function loadDeviceKey(
  userId: UserId,
  factory: IDBFactory = indexedDB,
): Promise<DeviceKeySeed | undefined> {
  const raw: unknown = await withStore(factory, "readonly", (store) => store.get(userId));
  if (raw === undefined) return undefined;
  const stored = StoredDeviceKey.type(raw);
  if (stored instanceof type.errors) {
    console.warn(`Ignoring an unreadable device key for user ${userId}: ${stored.summary}`);
    return undefined;
  }
  const seed = fromBase64Url(stored.seed);
  if (stored.user_id !== userId || seed.length !== DEVICE_KEY_SEED_BYTES) {
    console.warn(`Ignoring a device key stored for user ${userId} that does not fit them.`);
    return undefined;
  }
  return { device_id: stored.device_id, seed };
}

/** Removes a user's device key from this device. */
export async function deleteDeviceKey(
  userId: UserId,
  factory: IDBFactory = indexedDB,
): Promise<void> {
  await withStore(factory, "readwrite", (store) => store.delete(userId));
}

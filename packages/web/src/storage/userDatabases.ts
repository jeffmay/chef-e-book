import {
  AccountChange,
  appendAccountEntries,
  DEVICE_KEY_ALGORITHM,
  DeviceId,
  deviceKeyPairFromSeed,
  generateDeviceKeySeed,
  hashShortPassword,
  randomId,
  readUserAccount,
  SERVER_ORIGIN,
  signAccountEntry,
  type NewDeviceKey,
  type SignedAccountEntry,
  UserId,
  verifyShortPassword,
  type ShortPasswordOptions,
  type UserAccount,
} from "@recipe-book/shared";
import type { ReadonlyDeep } from "type-fest";
import { IndexeddbPersistence } from "y-indexeddb";
import * as Y from "yjs";
import { deleteDeviceKey, loadDeviceKey, saveDeviceKey } from "./deviceKeyStore.ts";
import type { UserRegistryEntry } from "./userRegistry.ts";

/** The IndexedDB database holding a user's account document on this device. */
export function userDatabaseName(userId: UserId): string {
  return `user-${userId}`;
}

/** A user's document, opened on its own. The caller must `dispose` it. */
export type LoadedUser = {
  doc: Y.Doc;
  /** Closes the database after any pending writes have been stored, and frees the document. */
  dispose: () => Promise<void>;
};

/** Opens a user's account document from this device. */
export async function loadUserDoc(userId: UserId): Promise<LoadedUser> {
  const doc = new Y.Doc();
  const persistence = new IndexeddbPersistence(userDatabaseName(userId), doc);
  try {
    await persistence.whenSynced;
  } catch (e) {
    await persistence.destroy();
    doc.destroy();
    throw e;
  }
  return {
    doc,
    dispose: async () => {
      await persistence.destroy();
      doc.destroy();
    },
  };
}

const BROWSERS = [
  [/Edg\//, "Edge"],
  [/Firefox\//, "Firefox"],
  [/Chrome\//, "Chrome"],
  [/Safari\//, "Safari"],
] as const satisfies [RegExp, string][];
const SYSTEMS = [
  [/Android/, "Android"],
  [/iPhone|iPad|iPod/, "iOS"],
  [/Mac OS X/, "macOS"],
  [/Windows/, "Windows"],
  [/Linux/, "Linux"],
] as const satisfies [RegExp, string][];

/** A short name for this browser, recorded with the device key so the user can tell devices apart. */
export function describeThisDevice(
  userAgent: string = globalThis.navigator?.userAgent ?? "",
): string {
  const browser = BROWSERS.find(([pattern]) => pattern.test(userAgent))?.[1] ?? "A browser";
  const system = SYSTEMS.find(([pattern]) => pattern.test(userAgent))?.[1];
  return system === undefined ? browser : `${browser} on ${system}`;
}

export type CreateDeviceUserInput = {
  name: string;
  /** Asked for when switching to this user on this device. Optional. */
  shortPassword?: string;
  /** Cost settings and cancellation for hashing the short password. */
  passwordOptions?: ShortPasswordOptions;
  now?: number;
};

/**
 * Creates a user on this device, with no server: a new device key (its seed kept on this device),
 * a `create_user` entry it signs, and a `set_short_password` entry when one is given, stored in the
 * user's own document. Returns the registry entry to list; the caller adds it.
 *
 * The seed is stored before the document, and removed again if the document cannot be written, so
 * a failure never leaves an account this device cannot sign for.
 */
export async function createDeviceUser(
  input: ReadonlyDeep<CreateDeviceUserInput>,
): Promise<UserRegistryEntry> {
  const name = input.name.trim();
  if (name === "") throw new Error("Give the user a name.");
  const now = input.now ?? Date.now();
  // Hash first: it is the slow step, and it may be cancelled before anything is stored.
  const shortPasswordHash =
    input.shortPassword === undefined
      ? undefined
      : await hashShortPassword(input.shortPassword, input.passwordOptions);

  const userId = randomId(UserId);
  const deviceId = randomId(DeviceId);
  const seed = generateDeviceKeySeed();
  const pair = deviceKeyPairFromSeed(seed);
  const sign = (change: AccountChange) =>
    signAccountEntry({
      user_id: userId,
      device_id: deviceId,
      secret_key: pair.secret_key,
      change,
      signed_at: now,
    });
  const entries = [
    sign({
      change_type: "create_user",
      name,
      device: {
        device_id: deviceId,
        name: describeThisDevice(),
        algorithm: DEVICE_KEY_ALGORITHM,
        public_key: pair.public_key,
        added_at: now,
      },
    }),
    ...(shortPasswordHash === undefined
      ? []
      : [sign({ change_type: "set_short_password", short_password_hash: shortPasswordHash })]),
  ];

  await saveDeviceKey(userId, { device_id: deviceId, seed });
  try {
    const user = await loadUserDoc(userId);
    try {
      appendAccountEntries(user.doc, entries);
    } finally {
      await user.dispose();
    }
  } catch (e) {
    await deleteDeviceKey(userId).catch(() => undefined);
    throw e;
  }
  return {
    id: userId,
    name,
    device_id: deviceId,
    has_short_password: shortPasswordHash !== undefined,
    created_at: now,
    last_used_at: now,
  };
}

/**
 * Signs `changes` with this device's key for the user, without storing them. Throws when this
 * device has no key for the user, or the key is not one the account in `doc` lists (a device that
 * logged in from a server is not on the account until another device approves it).
 */
export async function signAccountChanges(
  doc: Y.Doc,
  userId: UserId,
  changes: ReadonlyDeep<AccountChange[]>,
  now: number = Date.now(),
): Promise<SignedAccountEntry[]> {
  const key = await loadDeviceKey(userId);
  if (key === undefined) {
    throw new Error("This device has no key for this user, so it cannot change their account.");
  }
  const account = readUserAccount(doc, userId);
  if (account?.devices.some((device) => device.device_id === key.device_id) !== true) {
    throw new Error(
      "This device is not on the account yet, so it cannot change it. Approve it from another of your devices.",
    );
  }
  const { secret_key } = deviceKeyPairFromSeed(key.seed);
  return changes.map((change) =>
    signAccountEntry({
      user_id: userId,
      device_id: key.device_id,
      secret_key,
      change: AccountChange.type.assert(change),
      signed_at: now,
    }),
  );
}

/** Signs `changes` (see {@link signAccountChanges}) and appends them to `doc` in one transaction. */
export async function signUserChanges(
  doc: Y.Doc,
  userId: UserId,
  changes: ReadonlyDeep<AccountChange[]>,
  now: number = Date.now(),
): Promise<void> {
  appendAccountEntries(doc, await signAccountChanges(doc, userId, changes, now));
}

/** A new key for this device, for a user whose account was made elsewhere. */
export type NewDeviceSeed = { device_id: DeviceId; seed: Uint8Array };

export function newDeviceKey(now: number = Date.now()): NewDeviceSeed & NewDeviceKey {
  const deviceId = randomId(DeviceId);
  const seed = generateDeviceKeySeed();
  const pair = deviceKeyPairFromSeed(seed);
  return {
    device_id: deviceId,
    seed,
    secret_key: pair.secret_key,
    device: {
      device_id: deviceId,
      name: describeThisDevice(),
      algorithm: DEVICE_KEY_ALGORITHM,
      public_key: pair.public_key,
      added_at: now,
    },
  };
}

/**
 * Keeps an account that came from a server on this device: the new device key's seed, then the
 * user's document. Returns the registry entry to list; the caller adds it. As in
 * {@link createDeviceUser}, a document that cannot be written takes the seed with it.
 */
export async function adoptDeviceUser(
  input: ReadonlyDeep<{ user_id: UserId; key: NewDeviceSeed; now?: number }> & { doc: Y.Doc },
): Promise<UserRegistryEntry> {
  const now = input.now ?? Date.now();
  const account = readUserAccount(input.doc, input.user_id);
  if (account === undefined) throw new Error("The server's copy holds no account.");
  await saveDeviceKey(input.user_id, { device_id: input.key.device_id, seed: input.key.seed });
  try {
    const user = await loadUserDoc(input.user_id);
    try {
      Y.applyUpdate(user.doc, Y.encodeStateAsUpdate(input.doc), SERVER_ORIGIN);
    } finally {
      await user.dispose();
    }
  } catch (e) {
    await deleteDeviceKey(input.user_id).catch(() => undefined);
    throw e;
  }
  return {
    id: input.user_id,
    name: account.name,
    device_id: input.key.device_id,
    has_short_password: account.short_password_hash !== undefined,
    created_at: now,
    last_used_at: now,
  };
}

export type UnlockResult =
  | { status: "unlocked"; account: UserAccount }
  /** The account has a short password and none was given. */
  | { status: "password_required" }
  | { status: "wrong_password" }
  /** The user's document holds no readable account on this device. */
  | { status: "no_account" };

/**
 * Checks whether `password` lets someone switch to the user on this device. A user with no short
 * password is unlocked without one. The account (and so the password hash) is read from the user's
 * own document, never from the registry's cache. Rejects only when `signal` aborts.
 */
export async function unlockDeviceUser(
  entry: ReadonlyDeep<UserRegistryEntry>,
  password: string | undefined,
  signal?: AbortSignal,
): Promise<UnlockResult> {
  const user = await loadUserDoc(entry.id);
  let account: UserAccount | undefined;
  try {
    account = readUserAccount(user.doc, entry.id);
  } finally {
    await user.dispose();
  }
  if (account === undefined) return { status: "no_account" };
  const hash = account.short_password_hash;
  if (hash === undefined) return { status: "unlocked", account };
  if (password === undefined) return { status: "password_required" };
  return (await verifyShortPassword(password, hash, signal))
    ? { status: "unlocked", account }
    : { status: "wrong_password" };
}

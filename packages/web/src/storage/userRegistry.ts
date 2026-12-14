import { Companion, DeviceId, UserId } from "@recipe-book/shared";
import { type } from "arktype";
import type { ReadonlyDeep } from "type-fest";
import { readLocalStorage } from "./safeLocalStorage.ts";

/** Where the list of users on this device lives. One key, so the list and the active id stay in step. */
export const USER_REGISTRY_KEY = "chefe_users" as const;

/**
 * One user this device knows about. `name` and `has_short_password` are caches of the account in
 * the user's own document (which leads), so the picker can show them before that document loads.
 * `device_id` is the device key this user signs with **here**: each user on a shared device gets
 * their own, so no user can sign another's account changes.
 */
export const UserRegistryEntry = Companion(
  "UserRegistryEntry",
  type({
    id: UserId.type,
    name: "string > 0",
    device_id: DeviceId.type,
    has_short_password: "boolean",
    created_at: "number.epoch",
    last_used_at: "number.epoch",
    /** Whether a linked server last said the user has Server AI (a cache, for the user picker). */
    "licensed?": "boolean",
  }),
);
export type UserRegistryEntry = typeof UserRegistryEntry.type.infer;

/**
 * The users on this device, and which one is using it. Device-local: each user's account is its own
 * Yjs document in IndexedDB, and their device key seed is stored beside it (`deviceKeyStore.ts`).
 */
export const UserRegistry = Companion(
  "UserRegistry",
  type({
    users: UserRegistryEntry.type.array(),
    "active_user_id?": UserId.type,
  }),
);
export type UserRegistry = typeof UserRegistry.type.infer;

export function emptyUserRegistry(): UserRegistry {
  return { users: [] };
}

/** Drops duplicate ids (the first wins) and an active id that names no user. */
export function normalizeUserRegistry(registry: ReadonlyDeep<UserRegistry>): UserRegistry {
  const seen = new Set<string>();
  const users: UserRegistryEntry[] = [];
  for (const entry of registry.users) {
    if (seen.has(entry.id)) continue;
    seen.add(entry.id);
    users.push({ ...entry });
  }
  const active = registry.active_user_id;
  return { users, ...(active !== undefined && seen.has(active) && { active_user_id: active }) };
}

export function findUserEntry(
  registry: ReadonlyDeep<UserRegistry>,
  id: UserId,
): UserRegistryEntry | undefined {
  const entry = registry.users.find((user) => user.id === id);
  return entry === undefined ? undefined : { ...entry };
}

/** The user using the device, if anyone is. */
export function findActiveUser(
  registry: ReadonlyDeep<UserRegistry>,
): UserRegistryEntry | undefined {
  const id = registry.active_user_id;
  return id === undefined ? undefined : findUserEntry(registry, id);
}

/** Most recently used first; ties broken by name so the order is stable. */
export function sortUsersByRecent(users: ReadonlyDeep<UserRegistryEntry[]>): UserRegistryEntry[] {
  return users
    .map((user) => ({ ...user }))
    .sort((a, b) => b.last_used_at - a.last_used_at || a.name.localeCompare(b.name));
}

/** Adds a user without switching to them. A user whose id is already listed is ignored. */
export function addUserEntry(
  registry: ReadonlyDeep<UserRegistry>,
  entry: ReadonlyDeep<UserRegistryEntry>,
): UserRegistry {
  return normalizeUserRegistry({ ...registry, users: [...registry.users, entry] });
}

/** Makes a listed user the active one and stamps when. An id that names no user changes nothing. */
export function activateUserEntry(
  registry: ReadonlyDeep<UserRegistry>,
  id: UserId,
  now: number,
): UserRegistry {
  if (findUserEntry(registry, id) === undefined) return normalizeUserRegistry(registry);
  return normalizeUserRegistry({
    users: registry.users.map((user) => (user.id === id ? { ...user, last_used_at: now } : user)),
    active_user_id: id,
  });
}

/** Back to the user picker: nobody is using the device. */
export function deactivateUser(registry: ReadonlyDeep<UserRegistry>): UserRegistry {
  return normalizeUserRegistry({ users: registry.users });
}

/** What the registry caches about a user: from their account, and from their linked servers. */
export type UserEntryCache = { name?: string; has_short_password?: boolean; licensed?: boolean };

/**
 * Refreshes a user's cached name and password flag from their account, and whether they hold a
 * Server AI license. Blank names are ignored.
 */
export function updateUserEntryCache(
  registry: ReadonlyDeep<UserRegistry>,
  id: UserId,
  cache: ReadonlyDeep<UserEntryCache>,
): UserRegistry {
  const name = cache.name?.trim();
  return normalizeUserRegistry({
    ...registry,
    users: registry.users.map((user) =>
      user.id !== id
        ? user
        : {
            ...user,
            ...(name !== undefined && name !== "" && { name }),
            ...(cache.has_short_password !== undefined && {
              has_short_password: cache.has_short_password,
            }),
            ...(cache.licensed !== undefined && { licensed: cache.licensed }),
          },
    ),
  });
}

const StoredRegistryShape = type({ users: "unknown[]", "active_user_id?": "unknown" });

/**
 * Reads the registry from `localStorage`, never throwing. Every valid entry is kept and only a
 * malformed one is dropped (with a warning), so one bad entry never hides the other users.
 */
export function readUserRegistry(): UserRegistry {
  const raw = readLocalStorage(USER_REGISTRY_KEY);
  if (raw === null) return emptyUserRegistry();
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch (error) {
    console.warn(`Invalid JSON in localStorage, key='${USER_REGISTRY_KEY}':`, error);
    return emptyUserRegistry();
  }
  const shape = StoredRegistryShape(json);
  if (shape instanceof type.errors) {
    console.warn(`Failed to load UserRegistry from localStorage: ${shape.summary}`);
    return emptyUserRegistry();
  }
  const users: UserRegistryEntry[] = [];
  for (const candidate of shape.users) {
    const entry = UserRegistryEntry.type(candidate);
    if (entry instanceof type.errors) {
      console.warn(`Dropping an invalid user from localStorage: ${entry.summary}`);
    } else {
      users.push(entry);
    }
  }
  const active = UserId.type(shape.active_user_id);
  return normalizeUserRegistry({
    users,
    ...(!(active instanceof type.errors) && { active_user_id: active }),
  });
}

import type { UserId } from "@recipe-book/shared";
import { useCallback, useMemo, useState } from "react";
import { joinFromServer, type JoinDeps } from "../server/joinFromServer.ts";
import type { ReadonlyDeep } from "type-fest";
import { writeLocalStorage } from "../storage/safeLocalStorage.ts";
import {
  createDeviceUser,
  unlockDeviceUser,
  type CreateDeviceUserInput,
  type UnlockResult,
} from "../storage/userDatabases.ts";
import {
  activateUserEntry,
  addUserEntry,
  deactivateUser,
  findActiveUser,
  findUserEntry,
  readUserRegistry,
  sortUsersByRecent,
  updateUserEntryCache,
  USER_REGISTRY_KEY,
  type UserRegistry,
  type UserRegistryEntry,
} from "../storage/userRegistry.ts";

export interface DeviceUsersStore {
  /** Every user on this device, most recently used first. */
  users: UserRegistryEntry[];
  /** The user using the device, or `null` while the user picker is showing. */
  activeUser: UserRegistryEntry | null;
  /** Creates a user on this device and switches to them. Rejects (creating nothing) on failure. */
  createUser: (input: ReadonlyDeep<CreateDeviceUserInput>) => Promise<UserRegistryEntry>;
  /**
   * Logs in to a server with a passkey and brings that account to this device (see
   * `joinFromServer`), making it the active user. Returns why it could not, or `null`.
   */
  joinUser: (address: string, username: string) => Promise<string | null>;
  /**
   * Switches to a user, checking their short password (if they have one) against their account.
   * Only an `unlocked` result switches. Rejects only when `signal` aborts.
   */
  unlockUser: (id: UserId, password?: string, signal?: AbortSignal) => Promise<UnlockResult>;
  /** Leaves the active user for the picker. */
  signOut: () => void;
  /** Refreshes a user's cached name and password flag from their account. */
  updateUserCache: (
    id: UserId,
    cache: ReadonlyDeep<{ name?: string; has_short_password?: boolean }>,
  ) => void;
}

/**
 * The users on this device, kept in `localStorage` like the book list: read once on the first
 * render, so a reload paints the right screen directly, and written through on every change.
 */
export function useDeviceUsers(joinDeps?: JoinDeps): DeviceUsersStore {
  const [registry, setRegistry] = useState<UserRegistry>(() => readUserRegistry());

  /** Applies a change and writes it through. React may call the updater twice; the write is idempotent. */
  const update = useCallback((change: (prev: UserRegistry) => UserRegistry) => {
    setRegistry((prev) => {
      const next = change(prev);
      writeLocalStorage(USER_REGISTRY_KEY, JSON.stringify(next));
      return next;
    });
  }, []);

  const createUser = useCallback(
    async (input: ReadonlyDeep<CreateDeviceUserInput>) => {
      const entry = await createDeviceUser(input);
      update((prev) => activateUserEntry(addUserEntry(prev, entry), entry.id, entry.last_used_at));
      return entry;
    },
    [update],
  );

  const joinUser = useCallback(
    async (address: string, username: string) => {
      const outcome = await joinFromServer(
        address,
        username,
        ({ id }) => registry.users.some((user) => user.id === id),
        joinDeps,
      );
      if (!outcome.ok) return outcome.message;
      const { entry } = outcome;
      update((prev) => activateUserEntry(addUserEntry(prev, entry), entry.id, entry.last_used_at));
      return null;
    },
    [registry.users, joinDeps, update],
  );

  const unlockUser = useCallback(
    async (id: UserId, password?: string, signal?: AbortSignal) => {
      const entry = findUserEntry(registry, id);
      if (entry === undefined) return { status: "no_account" } satisfies UnlockResult;
      const result = await unlockDeviceUser(entry, password, signal);
      if (result.status === "unlocked") {
        const now = Date.now();
        update((prev) =>
          activateUserEntry(
            updateUserEntryCache(prev, id, {
              name: result.account.name,
              has_short_password: result.account.short_password_hash !== undefined,
            }),
            id,
            now,
          ),
        );
      } else if (result.status === "password_required") {
        // The cache said otherwise; correct it so the picker asks up front next time.
        update((prev) => updateUserEntryCache(prev, id, { has_short_password: true }));
      }
      return result;
    },
    [registry, update],
  );

  const signOut = useCallback(() => update(deactivateUser), [update]);

  const updateUserCache = useCallback(
    (id: UserId, cache: ReadonlyDeep<{ name?: string; has_short_password?: boolean }>) =>
      update((prev) => updateUserEntryCache(prev, id, cache)),
    [update],
  );

  const users = useMemo(() => sortUsersByRecent(registry.users), [registry.users]);
  const activeUser = useMemo(() => findActiveUser(registry) ?? null, [registry]);

  return { users, activeUser, createUser, joinUser, unlockUser, signOut, updateUserCache };
}

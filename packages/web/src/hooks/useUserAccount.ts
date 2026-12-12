import {
  getAccountLogYarray,
  hashShortPassword,
  readUserAccount,
  verifyShortPassword,
  type ShortPasswordOptions,
  type UserAccount,
} from "@recipe-book/shared";
import { useCallback, useEffect, useRef, useState } from "react";
import type { ReadonlyDeep } from "type-fest";
import { IndexeddbPersistence } from "y-indexeddb";
import * as Y from "yjs";
import { signUserChanges, userDatabaseName } from "../storage/userDatabases.ts";
import type { UserRegistryEntry } from "../storage/userRegistry.ts";

export interface UserAccountStore {
  /** The account replayed from the user's document; `undefined` until it has loaded. */
  account: UserAccount | undefined;
  /** Renames the user: a `rename_user` change signed by this device. */
  rename: (name: string) => Promise<void>;
  /**
   * Sets or changes the short password. When the account already has one, `current` must match it
   * (so someone else on the device cannot change it); rejects with a message when it does not.
   */
  setShortPassword: (
    current: string | undefined,
    next: string,
    options?: ShortPasswordOptions,
  ) => Promise<void>;
}

/**
 * The active user's account, live from their document on this device, and the changes this device
 * can sign for them. `onAccountChange` hears every change (from here or, later, a server), so the
 * registry's cached name and password flag follow the account.
 */
export function useUserAccount(
  user: ReadonlyDeep<UserRegistryEntry>,
  onAccountChange: (account: UserAccount) => void,
): UserAccountStore {
  const docRef = useRef(new Y.Doc());
  const [account, setAccount] = useState<UserAccount | undefined>(undefined);
  const userId = user.id;
  const listener = useRef(onAccountChange);
  useEffect(() => {
    listener.current = onAccountChange;
  }, [onAccountChange]);

  useEffect(() => {
    const doc = docRef.current;
    const persistence = new IndexeddbPersistence(userDatabaseName(userId), doc);
    const log = getAccountLogYarray(doc);
    const read = () => {
      const next = readUserAccount(doc, userId);
      setAccount(next);
      if (next !== undefined) listener.current(next);
    };
    log.observe(read);
    let cancelled = false;
    void persistence.whenSynced.then(() => {
      if (!cancelled) read();
    });
    return () => {
      cancelled = true;
      log.unobserve(read);
      void persistence.destroy();
    };
  }, [userId]);

  const rename = useCallback(
    async (name: string) => {
      const trimmed = name.trim();
      if (trimmed === "") throw new Error("Give the user a name.");
      await signUserChanges(docRef.current, userId, [
        { change_type: "rename_user", name: trimmed },
      ]);
    },
    [userId],
  );

  const setShortPassword = useCallback(
    async (current: string | undefined, next: string, options?: ShortPasswordOptions) => {
      const stored = readUserAccount(docRef.current, userId)?.short_password_hash;
      if (stored !== undefined) {
        const matches =
          current !== undefined && (await verifyShortPassword(current, stored, options?.signal));
        if (!matches) throw new Error("The current short password is not right.");
      }
      const hash = await hashShortPassword(next, options);
      await signUserChanges(docRef.current, userId, [
        { change_type: "set_short_password", short_password_hash: hash },
      ]);
    },
    [userId],
  );

  return { account, rename, setShortPassword };
}

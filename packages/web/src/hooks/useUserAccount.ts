import {
  clearSyncFailure,
  getAccountLogYarray,
  getSyncFailures,
  getSyncFailuresYmap,
  hashShortPassword,
  readUserAccount,
  verifyShortPassword,
  type ShortPasswordOptions,
  type SyncFailure,
  type UserAccount,
} from "@recipe-book/shared";
import { useCallback, useEffect, useRef, useState } from "react";
import type { ReadonlyDeep } from "type-fest";
import { IndexeddbPersistence } from "y-indexeddb";
import * as Y from "yjs";
import { signUserChanges, userDatabaseName } from "../storage/userDatabases.ts";
import type { UserRegistryEntry } from "../storage/userRegistry.ts";

export interface UserAccountStore {
  /** The user's document, live: what servers sync. */
  doc: Y.Doc;
  /** The account replayed from the user's document; `undefined` until it has loaded. */
  account: UserAccount | undefined;
  /**
   * Whether this device's key is on the account. A device that joined from a server is not until
   * another of the user's devices approves it, and cannot change the account until then.
   */
  deviceOnAccount: boolean;
  /** Updates a server refused, from any of the user's devices, newest first. */
  syncFailures: SyncFailure[];
  /** Forgets a sync failure once the user has read it (on every device). */
  dismissSyncFailure: (failureId: string) => void;
  /**
   * Renames the user: a `rename_user` change signed by this device. Like every change, it waits
   * for the account to load, so it never acts on (or checks against) an empty document.
   */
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
  const [syncFailures, setSyncFailures] = useState<SyncFailure[]>([]);
  const userId = user.id;
  // Resolves once the user's document has loaded from IndexedDB; each mount of the effect
  // replaces it.
  const loaded = useRef<Promise<void> | null>(null);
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
    const failures = getSyncFailuresYmap(doc);
    const readFailures = () =>
      setSyncFailures(getSyncFailures(doc).sort((a, b) => b.failed_at - a.failed_at));
    log.observe(read);
    failures.observe(readFailures);
    let cancelled = false;
    loaded.current = persistence.whenSynced.then(() => {
      if (cancelled) return;
      read();
      readFailures();
    });
    return () => {
      cancelled = true;
      log.unobserve(read);
      failures.unobserve(readFailures);
      void persistence.destroy();
    };
  }, [userId]);

  /**
   * The account once the document has loaded. Before then the document is empty, so a check
   * against it (the current short password) would pass by finding nothing to check.
   */
  const loadedAccount = useCallback(async (): Promise<UserAccount> => {
    await loaded.current;
    const found = readUserAccount(docRef.current, userId);
    if (found === undefined) throw new Error("This user's account is not on this device.");
    return found;
  }, [userId]);

  const rename = useCallback(
    async (name: string) => {
      const trimmed = name.trim();
      if (trimmed === "") throw new Error("Give the user a name.");
      await loadedAccount();
      await signUserChanges(docRef.current, userId, [
        { change_type: "rename_user", name: trimmed },
      ]);
    },
    [userId, loadedAccount],
  );

  const setShortPassword = useCallback(
    async (current: string | undefined, next: string, options?: ShortPasswordOptions) => {
      const stored = (await loadedAccount()).short_password_hash;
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
    [userId, loadedAccount],
  );

  const dismissSyncFailure = useCallback(
    (failureId: string) => clearSyncFailure(docRef.current, failureId),
    [],
  );
  const deviceOnAccount =
    account?.devices.some((device) => device.device_id === user.device_id) === true;

  return {
    doc: docRef.current,
    account,
    deviceOnAccount,
    syncFailures,
    dismissSyncFailure,
    rename,
    setShortPassword,
  };
}

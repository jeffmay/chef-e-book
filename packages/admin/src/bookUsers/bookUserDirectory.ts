import type { BookRole, BookUserId, DeviceKey, UserAccount } from "@recipe-book/shared";
import type { Db } from "../db/db.ts";
import { recordBookUserSeen } from "./bookUserRepository.ts";

/** A book the user has a role on, on this server. */
export type BookUserBook = { book_id: string; role: BookRole };

/** A new device waiting for one of the user's devices to approve it. */
export type PendingDevice = { device: DeviceKey; requested_at: number };

/** A book that removing a book user would delete from this server: they are its only owner. */
export type OrphanedBook = { book_id: string; other_members: number };

/**
 * What the console reads of book users from the sync server, which keeps their accounts, devices
 * and book roles outside the admin database. The server implements it; tests use a fake.
 */
export interface BookUserDirectory {
  /** The account as this server's copy of it reads, or `undefined` if the server has none. */
  account(id: BookUserId): Promise<UserAccount | undefined>;
  books(id: BookUserId): Promise<BookUserBook[]>;
  pendingDevices(id: BookUserId): Promise<PendingDevice[]>;
  /** Declines a new device's request. False when there was none. */
  declinePendingDevice(id: BookUserId, deviceId: string): Promise<boolean>;
  /** The books removing this book user would delete. */
  orphanedBooks(id: BookUserId): Promise<OrphanedBook[]>;
  /**
   * Removes the book user from this server: their account, username, passkey counters, waiting
   * device requests, book roles and requests for one, and every book they are the only owner of.
   * Their devices keep their own copies. Returns the ids of the books it deleted, which can differ
   * from what {@link orphanedBooks} said a moment before (an owner added meanwhile keeps a book).
   */
  remove(id: BookUserId): Promise<string[]>;
}

/** What the sync server tells the admin database as book users come and go. */
export interface AdminHooks {
  /** A book user joined, logged in or synced their account. Never rejects. */
  bookUserSeen(user: { id: BookUserId; username?: string | undefined }): Promise<void>;
}

/** Hooks that keep the `book_users` table. A failure is logged and never fails the request. */
export function createAdminHooks(db: Db, now: () => number = Date.now): AdminHooks {
  return {
    async bookUserSeen(user) {
      try {
        await recordBookUserSeen(db, user, now());
      } catch (error) {
        console.error("Could not record a book user in the admin database:", error);
      }
    },
  };
}

/** Hooks that do nothing: a server with no admin database. */
export const NO_ADMIN_HOOKS: AdminHooks = { bookUserSeen: async () => {} };

import type { BookRole, BookUserId, UserAccount } from "@recipe-book/shared";
import type {
  BookUserDirectory,
  OrphanedBook,
  PendingDevice,
} from "../bookUsers/bookUserDirectory.ts";

/** An in-memory stand-in for the sync server's book users, for console tests. */
export class FakeDirectory implements BookUserDirectory {
  readonly accounts = new Map<BookUserId, UserAccount>();
  readonly bookRoles = new Map<BookUserId, { book_id: string; role: BookRole }[]>();
  readonly pending = new Map<BookUserId, PendingDevice[]>();
  readonly orphans = new Map<BookUserId, OrphanedBook[]>();
  readonly removed: BookUserId[] = [];
  /** What `remove` deletes, when it should differ from `orphans` (an owner added meanwhile). */
  readonly deletesOnRemove = new Map<BookUserId, string[]>();

  async account(id: BookUserId) {
    return this.accounts.get(id);
  }

  async books(id: BookUserId) {
    return this.bookRoles.get(id) ?? [];
  }

  async pendingDevices(id: BookUserId) {
    return this.pending.get(id) ?? [];
  }

  async declinePendingDevice(id: BookUserId, deviceId: string) {
    const waiting = this.pending.get(id) ?? [];
    const kept = waiting.filter((entry) => entry.device.device_id !== deviceId);
    this.pending.set(id, kept);
    return kept.length !== waiting.length;
  }

  async orphanedBooks(id: BookUserId) {
    return this.orphans.get(id) ?? [];
  }

  async remove(id: BookUserId) {
    const deleted =
      this.deletesOnRemove.get(id) ?? (this.orphans.get(id) ?? []).map((book) => book.book_id);
    this.removed.push(id);
    this.accounts.delete(id);
    this.bookRoles.delete(id);
    this.pending.delete(id);
    return deleted;
  }
}

import { BookAccess, Companion, type BookRole, type UserId } from "@recipe-book/shared";
import { type } from "arktype";
import type { ReadonlyDeep } from "type-fest";
import { loadJson, saveJson } from "../auth/storeKeys.ts";
import { createMemoryCoordination } from "../coordination/coordination.ts";
import type { KeyedLock } from "../coordination/keyedLock.ts";
import type { DocumentStore } from "../storage/types.ts";

const UserBooks = Companion("UserBooks", type({ book_ids: "string[]" }));

/** Everyone a list names: its members, and whoever has a request waiting on it. */
function participants(access: ReadonlyDeep<BookAccess> | undefined): Set<string> {
  if (access === undefined) return new Set();
  return new Set([
    ...Object.keys(access.members),
    ...Object.values(access.requests).map((request) => request.user_id),
  ]);
}

/**
 * The authoritative access lists (`book_access` store): `book-<id>` holds a book's `BookAccess`, and
 * `user-<id>` the books a user is a member of or has a request waiting on, so finding them never
 * scans every book. Callers hold the book's lock while they read, change and save.
 */
export class BookAccessRepository {
  private readonly store: DocumentStore;
  /** A user's index is changed by several books, each under its own lock, so it needs its own. */
  private readonly indexLocks: KeyedLock;

  constructor(
    store: DocumentStore,
    indexLocks: KeyedLock = createMemoryCoordination().locks("book-access-index"),
  ) {
    this.store = store;
    this.indexLocks = indexLocks;
  }

  async get(bookId: string): Promise<BookAccess | undefined> {
    const raw = await loadJson(this.store, `book-${bookId}`);
    if (raw === undefined) return undefined;
    const access = BookAccess.type(raw);
    if (access instanceof type.errors) {
      // Refuse to guess: a book whose list cannot be read is closed until someone fixes it.
      throw new Error(`The access list of book ${bookId} is invalid: ${access.summary}`);
    }
    return access;
  }

  /** Saves a book's list and moves the book in or out of each member's index. */
  async save(
    bookId: string,
    access: ReadonlyDeep<BookAccess>,
    previous: ReadonlyDeep<BookAccess> | undefined,
  ): Promise<void> {
    await saveJson(this.store, `book-${bookId}`, access);
    const before = participants(previous);
    const after = participants(access);
    for (const userId of after) {
      if (!before.has(userId)) await this.updateIndex(userId, (ids) => [...ids, bookId]);
    }
    for (const userId of before) {
      if (!after.has(userId))
        await this.updateIndex(userId, (ids) => ids.filter((id) => id !== bookId));
    }
  }

  /** Forgets a book's list, taking the book out of the index of everyone it named. */
  async remove(bookId: string, previous: ReadonlyDeep<BookAccess>): Promise<void> {
    for (const userId of participants(previous)) {
      await this.updateIndex(userId, (ids) => ids.filter((id) => id !== bookId));
    }
    await this.store.delete(`book-${bookId}`);
  }

  private async updateIndex(userId: string, change: (ids: string[]) => string[]): Promise<void> {
    const key = `user-${userId}`;
    await this.indexLocks.run(key, async () => {
      const index = UserBooks.type(await loadJson(this.store, key));
      const ids = index instanceof type.errors ? [] : index.book_ids;
      await saveJson(this.store, key, { book_ids: [...new Set(change(ids))].sort() });
    });
  }

  /**
   * The books whose lists name `userId`: as a member, or with a request waiting. A request already
   * waiting when requests began to be indexed is not here: only people added to or dropped from a
   * list move in an index.
   */
  async booksNaming(userId: UserId): Promise<string[]> {
    const index = UserBooks.type(await loadJson(this.store, `user-${userId}`));
    return index instanceof type.errors ? [] : index.book_ids;
  }

  /** The books `userId` has a role on, with that role. */
  async booksOf(userId: UserId): Promise<{ book_id: string; role: BookRole }[]> {
    const books: { book_id: string; role: BookRole }[] = [];
    for (const bookId of await this.booksNaming(userId)) {
      const role = (await this.get(bookId))?.members[userId]?.role;
      if (role !== undefined) books.push({ book_id: bookId, role });
    }
    return books;
  }
}

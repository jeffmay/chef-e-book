import { BookAccess, Companion, type BookRole, type UserId } from "@recipe-book/shared";
import { type } from "arktype";
import type { ReadonlyDeep } from "type-fest";
import { loadJson } from "../auth/storeKeys.ts";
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

/** How many times a change is made again after another writer got in first, before it gives up. */
const MAX_CHANGE_TRIES = 50;

/** What a change to a list decides: a new list to save, or nothing to save, and what to answer. */
export type AccessChange<R> = { save: ReadonlyDeep<BookAccess>; result: R } | { result: R };

/**
 * The authoritative access lists (`book_access` store): `book-<id>` holds a book's `BookAccess`, and
 * `user-<id>` the books a user is a member of or has a request waiting on, so finding them never
 * scans every book.
 *
 * Nothing here takes a lock. A list is created with one conditional create, changed with
 * compare-and-swap (`modify` reads, applies the change and saves only if no one else saved in
 * between, and starts again when someone did), and a user's index is changed the same way, so any
 * number of server instances can share the store without losing an update.
 */
export class BookAccessRepository {
  private readonly store: DocumentStore;

  constructor(store: DocumentStore) {
    this.store = store;
  }

  async get(bookId: string): Promise<BookAccess | undefined> {
    return (await this.read(bookId))?.access;
  }

  private async read(bookId: string): Promise<{ access: BookAccess; version: string } | undefined> {
    const found = await this.store.loadVersioned(`book-${bookId}`);
    if (found === null) return undefined;
    const access = BookAccess.type(JSON.parse(new TextDecoder().decode(found.data)));
    if (access instanceof type.errors) {
      // Refuse to guess: a book whose list cannot be read is closed until someone fixes it.
      throw new Error(`The access list of book ${bookId} is invalid: ${access.summary}`);
    }
    return { access, version: found.version };
  }

  /** Creates a book's list and puts the book in each member's index. `false` if it already exists. */
  async create(bookId: string, access: ReadonlyDeep<BookAccess>): Promise<boolean> {
    const created = await this.store.saveIfAbsent(`book-${bookId}`, encode(access));
    if (created) await this.moveInIndexes(bookId, undefined, access);
    return created;
  }

  /**
   * Changes a book's list. `change` is given a copy of the current list and decides what to save
   * (or nothing); it may run more than once, so it must have no effects of its own. Resolves
   * `undefined` when the book has no list, else what `change` answered for the list that was saved.
   */
  async modify<R>(
    bookId: string,
    change: (current: BookAccess) => AccessChange<R>,
  ): Promise<{ result: R } | undefined> {
    for (let tries = 0; tries < MAX_CHANGE_TRIES; tries++) {
      const current = await this.read(bookId);
      if (current === undefined) return undefined;
      const decided = change(structuredClone(current.access));
      if (!("save" in decided)) return { result: decided.result };
      if (await this.store.saveIfVersion(`book-${bookId}`, encode(decided.save), current.version)) {
        await this.moveInIndexes(bookId, current.access, decided.save);
        return { result: decided.result };
      }
    }
    throw new Error(`The access list of book ${bookId} kept changing under this change.`);
  }

  /** Forgets a book's list, taking the book out of the index of everyone it named. */
  async remove(bookId: string, previous: ReadonlyDeep<BookAccess>): Promise<void> {
    for (const userId of participants(previous)) {
      await this.updateIndex(userId, (ids) => ids.filter((id) => id !== bookId));
    }
    await this.store.delete(`book-${bookId}`);
  }

  /** Moves the book in or out of each user's index, as the people a list names changed. */
  private async moveInIndexes(
    bookId: string,
    previous: ReadonlyDeep<BookAccess> | undefined,
    access: ReadonlyDeep<BookAccess>,
  ): Promise<void> {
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

  /** A user's index is changed by several books at once, so it is a compare-and-swap too. */
  private async updateIndex(userId: string, change: (ids: string[]) => string[]): Promise<void> {
    const key = `user-${userId}`;
    for (let tries = 0; tries < MAX_CHANGE_TRIES; tries++) {
      const found = await this.store.loadVersioned(key);
      const index =
        found === null
          ? undefined
          : UserBooks.type(JSON.parse(new TextDecoder().decode(found.data)));
      const ids = index === undefined || index instanceof type.errors ? [] : index.book_ids;
      const next = encode({ book_ids: [...new Set(change(ids))].sort() });
      const saved =
        found === null
          ? await this.store.saveIfAbsent(key, next)
          : await this.store.saveIfVersion(key, next, found.version);
      if (saved) return;
    }
    throw new Error(`The index of user ${userId} kept changing under this change.`);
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

function encode(value: unknown): Uint8Array {
  return new TextEncoder().encode(JSON.stringify(value));
}

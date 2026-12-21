import {
  AccessRequestId,
  checkBookUpdate,
  randomId,
  roleCanManage,
  writeBookAccessMirror,
  type AccessRequest,
  type BookAccess,
  type BookRole,
  type ServerUrl,
  type UserId,
} from "@recipe-book/shared";
import * as Y from "yjs";
import { createMemoryCoordination } from "../coordination/coordination.ts";
import type { KeyedLock } from "../coordination/keyedLock.ts";
import type { DocumentStore } from "../storage/types.ts";
import type { BookAccessRepository } from "./bookAccessRepository.ts";

export type BookResult<T> = ({ ok: true } & T) | { ok: false; status: number; reason: string };

function refuse(status: number, reason: string): { ok: false; status: number; reason: string } {
  return { ok: false, status, reason };
}

function ownerCount(access: BookAccess): number {
  return Object.values(access.members).filter((m) => m.role === "owner").length;
}

/**
 * Books and who may use them on this server. Every sync of a book runs under that book's lock. A
 * change to its access list is a compare-and-swap (`BookAccessRepository.modify`), not a lock: the
 * list stays right however many instances change it at once. Each change is then mirrored into the
 * book document (under this server's URL, under the book's lock, from the list as it is by then) so
 * members see it on their next sync; a sync mirrors it too, so a mirror that was missed heals.
 */
export class BookService {
  private readonly books: DocumentStore;
  private readonly access: BookAccessRepository;
  private readonly server: ServerUrl;
  private readonly now: () => number;
  private readonly locks: KeyedLock;

  constructor(
    books: DocumentStore,
    access: BookAccessRepository,
    server: ServerUrl,
    now: () => number = Date.now,
    locks: KeyedLock = createMemoryCoordination(now).locks("books"),
  ) {
    this.locks = locks;
    this.books = books;
    this.access = access;
    this.server = server;
    this.now = now;
  }

  accessOf(bookId: string): Promise<BookAccess | undefined> {
    return this.access.get(bookId);
  }

  booksOf(userId: UserId): Promise<{ book_id: string; role: BookRole }[]> {
    return this.access.booksOf(userId);
  }

  async loadState(bookId: string): Promise<Uint8Array | null> {
    return this.books.load(bookId);
  }

  /**
   * Syncs a book for a user. The first user to sync a book to this server becomes its owner here
   * (that includes a book stored before access lists existed). After that only members may sync:
   * a viewer's update that would change anything is refused, as is any update to the mirrored
   * access lists. Returns the server's whole copy and the user's role.
   */
  async sync(
    bookId: string,
    userId: UserId,
    update: Uint8Array | undefined,
  ): Promise<BookResult<{ state: Uint8Array; role: BookRole }>> {
    return this.locks.run(bookId, async () => {
      let access = await this.access.get(bookId);
      if (access === undefined) {
        const now = this.now();
        const first: BookAccess = {
          members: { [userId]: { role: "owner", added_at: now } },
          requests: {},
          updated_at: now,
        };
        // Of several first syncs (on any instances) one conditional create decides the owner
        access = (await this.access.create(bookId, first)) ? first : await this.access.get(bookId);
        if (access === undefined) return refuse(404, "This book is not on this server.");
      }
      const role = access.members[userId]?.role;
      if (role === undefined) {
        return refuse(403, "You have no role on this book here. Ask an owner for one.");
      }

      const state = await this.books.load(bookId);
      let changed = state === null;
      const doc = new Y.Doc();
      if (state !== null) Y.applyUpdate(doc, state);
      if (update !== undefined) {
        const check = checkBookUpdate(state, update, role, this.server);
        if (!check.ok) return refuse(check.status, check.reason);
        Y.applyUpdate(doc, update);
        changed ||= check.changed;
      }
      changed = writeBookAccessMirror(doc, this.server, access) || changed;
      const next = Y.encodeStateAsUpdate(doc);
      if (changed) await this.books.save(bookId, next);
      return { ok: true, state: next, role };
    });
  }

  /**
   * Changes a book's access list by compare-and-swap. `change` returns the new list or a refusal;
   * it may run more than once (when another change got in first), so it has no effects of its own.
   * The saved list is then mirrored into the book.
   */
  private async change<T>(
    bookId: string,
    change: (access: BookAccess) => BookResult<{ access: BookAccess; value: T }>,
  ): Promise<BookResult<{ value: T }>> {
    const decided = await this.access.modify<BookResult<{ value: T }>>(bookId, (current) => {
      const result = change(current);
      if (!result.ok) return { result };
      return {
        save: { ...result.access, updated_at: this.now() },
        result: { ok: true, value: result.value },
      };
    });
    if (decided === undefined) return refuse(404, "This book is not on this server.");
    if (decided.result.ok) await this.locks.run(bookId, () => this.mirrorAccess(bookId));
    return decided.result;
  }

  /**
   * Mirrors a book's access list into its document, as the list is now. Under the book's lock, so
   * it cannot overwrite a sync, and reading the list inside it, so two changes that mirror one after
   * the other leave the newer list.
   */
  private async mirrorAccess(bookId: string): Promise<void> {
    const access = await this.access.get(bookId);
    if (access === undefined) return;
    const state = await this.books.load(bookId);
    const doc = new Y.Doc();
    if (state !== null) Y.applyUpdate(doc, state);
    if (writeBookAccessMirror(doc, this.server, access)) {
      await this.books.save(bookId, Y.encodeStateAsUpdate(doc));
    }
  }

  /**
   * Asks for a role on a book. A second request from the same user replaces their first. A member
   * may ask for a different role (an editor asking to own the book).
   */
  requestAccess(
    bookId: string,
    userId: UserId,
    userName: string,
    role: BookRole,
  ): Promise<BookResult<{ value: AccessRequest }>> {
    return this.change(bookId, (access) => {
      if (access.members[userId]?.role === role) {
        return refuse(409, `You are already a${role === "owner" ? "n" : ""} ${role} of this book.`);
      }
      for (const [id, request] of Object.entries(access.requests)) {
        if (request.user_id === userId) delete access.requests[id];
      }
      const request: AccessRequest = {
        id: randomId(AccessRequestId),
        user_id: userId,
        user_name: userName,
        role,
        requested_at: this.now(),
      };
      access.requests[request.id] = request;
      return { ok: true, access, value: request };
    });
  }

  /** An owner approves a request (optionally with another role): the member is added, the request removed. */
  approve(
    bookId: string,
    ownerId: UserId,
    requestId: string,
    role: BookRole | undefined,
  ): Promise<BookResult<{ value: { user_id: UserId; role: BookRole } }>> {
    return this.change(bookId, (access) => {
      if (!this.isOwner(access, ownerId)) return refuse(403, "Only an owner can approve requests.");
      const request = access.requests[requestId];
      if (request === undefined) return refuse(404, "That request is gone.");
      const granted = role ?? request.role;
      const existing = access.members[request.user_id];
      if (existing?.role === "owner" && granted !== "owner" && ownerCount(access) === 1) {
        return refuse(409, "A book needs at least one owner.");
      }
      access.members[request.user_id] = { role: granted, added_at: this.now(), added_by: ownerId };
      delete access.requests[requestId];
      return { ok: true, access, value: { user_id: request.user_id, role: granted } };
    });
  }

  /** An owner declines a request, or the requester withdraws it. */
  decline(
    bookId: string,
    actorId: UserId,
    requestId: string,
  ): Promise<BookResult<{ value: null }>> {
    return this.change(bookId, (access) => {
      const request = access.requests[requestId];
      if (request === undefined) return refuse(404, "That request is gone.");
      if (request.user_id !== actorId && !this.isOwner(access, actorId)) {
        return refuse(403, "Only an owner or the requester can remove a request.");
      }
      delete access.requests[requestId];
      return { ok: true, access, value: null };
    });
  }

  /** An owner changes a member's role. The last owner cannot be demoted. */
  setRole(
    bookId: string,
    ownerId: UserId,
    memberId: UserId,
    role: BookRole,
  ): Promise<BookResult<{ value: null }>> {
    return this.change(bookId, (access) => {
      if (!this.isOwner(access, ownerId)) return refuse(403, "Only an owner can change roles.");
      const member = access.members[memberId];
      if (member === undefined) return refuse(404, "That user is not a member of this book.");
      if (member.role === "owner" && role !== "owner" && ownerCount(access) === 1) {
        return refuse(409, "A book needs at least one owner.");
      }
      access.members[memberId] = { ...member, role };
      return { ok: true, access, value: null };
    });
  }

  /** An owner removes a member, or a member leaves. The last owner cannot be removed. */
  removeMember(
    bookId: string,
    actorId: UserId,
    memberId: UserId,
  ): Promise<BookResult<{ value: null }>> {
    return this.change(bookId, (access) => {
      if (actorId !== memberId && !this.isOwner(access, actorId)) {
        return refuse(403, "Only an owner can remove another member.");
      }
      const member = access.members[memberId];
      if (member === undefined) return refuse(404, "That user is not a member of this book.");
      if (member.role === "owner" && ownerCount(access) === 1) {
        return refuse(409, "A book needs at least one owner.");
      }
      delete access.members[memberId];
      return { ok: true, access, value: null };
    });
  }

  /**
   * The books `userId` is the only owner of here, with how many other members each has: the books
   * removing them from this server would delete.
   */
  async orphanedBooks(userId: UserId): Promise<{ book_id: string; other_members: number }[]> {
    const orphaned: { book_id: string; other_members: number }[] = [];
    for (const { book_id, role } of await this.access.booksOf(userId)) {
      const access = role === "owner" ? await this.access.get(book_id) : undefined;
      if (access !== undefined && ownerCount(access) === 1) {
        orphaned.push({ book_id, other_members: Object.keys(access.members).length - 1 });
      }
    }
    return orphaned;
  }

  /**
   * Takes `userId` off every book on this server, with any request of theirs still waiting. A book
   * they are the only owner of is deleted from this server (its document and access list), since a
   * book always keeps an owner; members' devices keep their copies. Each book is decided under its
   * lock, so an owner added since {@link orphanedBooks} was read keeps the book. Returns the ids of
   * the books deleted.
   */
  async removeUser(userId: UserId): Promise<string[]> {
    const deleted: string[] = [];
    for (const book_id of await this.access.booksNaming(userId)) {
      const removed = await this.locks.run(book_id, async () => {
        const previous = await this.access.get(book_id);
        if (previous === undefined) return false;
        const member = previous.members[userId];
        if (member?.role === "owner" && ownerCount(previous) === 1) {
          await this.access.remove(book_id, previous);
          await this.books.delete(book_id);
          return true;
        }
        await this.access.modify(book_id, (access) => {
          const theirs = Object.entries(access.requests)
            .filter(([, request]) => request.user_id === userId)
            .map(([id]) => id);
          if (access.members[userId] === undefined && theirs.length === 0) return { result: null };
          delete access.members[userId];
          for (const id of theirs) delete access.requests[id];
          return { save: { ...access, updated_at: this.now() }, result: null };
        });
        await this.mirrorAccess(book_id);
        return false;
      });
      if (removed) deleted.push(book_id);
    }
    return deleted;
  }

  private isOwner(access: BookAccess, userId: UserId): boolean {
    const role = access.members[userId]?.role;
    return role !== undefined && roleCanManage(role);
  }
}

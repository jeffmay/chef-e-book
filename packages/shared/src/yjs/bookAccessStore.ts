import { type } from "arktype";
import type { ReadonlyDeep } from "type-fest";
import * as Y from "yjs";
import type { ServerUrl } from "../types/account.ts";
import { BookAccess, type BookRole } from "../types/bookAccess.ts";
import type { UserId } from "../types/recipeBook.ts";
import { SERVER_ORIGIN } from "./origins.ts";

/**
 * The book document's copy of each server's access list, keyed by that server's `ServerUrl`, so the
 * app can show members and requests offline. Only servers write it (with {@link SERVER_ORIGIN}); a
 * client update that changes it is refused. It is display data: each server's own copy decides.
 */
export const BOOK_ACCESS_MAP_KEY = "book_access";

export function getBookAccessYmap(doc: Y.Doc): Y.Map<unknown> {
  return doc.getMap(BOOK_ACCESS_MAP_KEY);
}

/** One server's access list as mirrored into the book, or `undefined` when absent or malformed. */
export function readBookAccessMirror(doc: Y.Doc, server: ServerUrl): BookAccess | undefined {
  const access = BookAccess.type(getBookAccessYmap(doc).get(server));
  return access instanceof type.errors ? undefined : access;
}

/** Every server's mirrored access list that is valid, by server. */
export function readAllBookAccessMirrors(doc: Y.Doc): Map<string, BookAccess> {
  const mirrors = new Map<string, BookAccess>();
  getBookAccessYmap(doc).forEach((raw, server) => {
    const access = BookAccess.type(raw);
    if (!(access instanceof type.errors)) mirrors.set(server, access);
  });
  return mirrors;
}

/**
 * Writes a server's access list into the book (server side only). Returns whether anything
 * changed, so an unchanged list adds nothing to the document's history.
 */
export function writeBookAccessMirror(
  doc: Y.Doc,
  server: ServerUrl,
  access: ReadonlyDeep<BookAccess>,
): boolean {
  const map = getBookAccessYmap(doc);
  if (JSON.stringify(map.get(server)) === JSON.stringify(access)) return false;
  doc.transact(() => map.set(server, BookAccess.type.assert(access)), SERVER_ORIGIN);
  return true;
}

/** The role `userId` has in a mirrored access list, if any. */
export function mirroredRole(
  access: ReadonlyDeep<BookAccess> | undefined,
  userId: UserId,
): BookRole | undefined {
  return access?.members[userId]?.role;
}

export type BookUpdateCheck =
  { ok: true; changed: boolean } | { ok: false; status: 400 | 403; reason: string };

/**
 * Decides whether a member with `role` may apply `update` to a book whose current state is `state`.
 * Refuses an update that cannot be applied, that changes the mirrored access lists (only servers
 * write them), or — for a viewer — that would change the book at all. `changed` says whether the
 * update adds anything the book did not already have.
 */
export function checkBookUpdate(
  state: Uint8Array | null,
  update: Uint8Array,
  role: BookRole,
): BookUpdateCheck {
  const doc = new Y.Doc();
  if (state !== null) Y.applyUpdate(doc, state);
  const before = Y.snapshot(doc);
  const accessBefore = JSON.stringify(getBookAccessYmap(doc).toJSON());
  try {
    Y.applyUpdate(doc, update);
  } catch {
    return { ok: false, status: 400, reason: "the update cannot be applied" };
  }
  const changed = !Y.equalSnapshots(before, Y.snapshot(doc));
  if (JSON.stringify(getBookAccessYmap(doc).toJSON()) !== accessBefore) {
    return { ok: false, status: 403, reason: "only the server may change who has access" };
  }
  if (changed && role === "viewer") {
    return { ok: false, status: 403, reason: "a viewer cannot change this book" };
  }
  return { ok: true, changed };
}

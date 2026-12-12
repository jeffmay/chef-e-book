import type { ReadonlyDeep } from "type-fest";
import * as Y from "yjs";
import { fromBase64NoPad, toBase64 } from "../crypto/base64.ts";
import type { BookRole } from "../types/bookAccess.ts";
import type { RecipeBookId, UserId } from "../types/recipeBook.ts";
import { mirroredRole, readBookAccessMirror } from "../yjs/bookAccessStore.ts";
import { SERVER_ORIGIN } from "../yjs/origins.ts";
import type { UserServerApi } from "./serverApi.ts";

export type BookSyncOutcome =
  | { status: "synced"; role: BookRole }
  /** The book is on the server but the user has no role on it there: they can ask for one. */
  | { status: "no_role" }
  | { status: "logged_out" }
  | { status: "refused"; message: string }
  | { status: "unavailable"; message: string };

/**
 * Syncs a book with one server: sends this device's copy (unless the user is a viewer there, whose
 * changes the server would refuse) and applies the server's whole copy with `SERVER_ORIGIN`, so it
 * is never undone and never sets off another sync.
 *
 * A 403 is either "no role here" or a viewer whose copy has changes (a role that was just lowered),
 * so the book is then asked for without sending anything, which tells the two apart.
 */
export async function syncBookDoc(
  input: ReadonlyDeep<{ api: UserServerApi; book_id: RecipeBookId; user_id: UserId }> & {
    doc: Y.Doc;
  },
): Promise<BookSyncOutcome> {
  const { api, doc, book_id, user_id } = input;
  const known = mirroredRole(readBookAccessMirror(doc, api.server), user_id);
  const update = known === "viewer" ? undefined : toBase64(Y.encodeStateAsUpdate(doc));
  let reply = await api.syncBook(book_id, update);
  if (!reply.ok && reply.status === 403 && update !== undefined) {
    reply = await api.syncBook(book_id);
  }
  if (!reply.ok) {
    if (reply.status === 401) return { status: "logged_out" };
    if (reply.status === 403) return { status: "no_role" };
    if (reply.status === 0 || reply.status >= 500) {
      return { status: "unavailable", message: reply.error };
    }
    return { status: "refused", message: reply.error };
  }
  Y.applyUpdate(doc, fromBase64NoPad(reply.value.update), SERVER_ORIGIN);
  return { status: "synced", role: reply.value.role };
}

/**
 * Fetches a book the user has a role on, sending nothing, for a device that does not have it yet.
 * Returns the server's whole copy, or why it could not.
 */
export async function fetchServerBook(
  api: UserServerApi,
  bookId: RecipeBookId,
): Promise<{ ok: true; update: Uint8Array; role: BookRole } | { ok: false; message: string }> {
  const reply = await api.syncBook(bookId);
  if (!reply.ok) {
    return {
      ok: false,
      message: reply.status === 403 ? "You have no role on this book there." : reply.error,
    };
  }
  return { ok: true, update: fromBase64NoPad(reply.value.update), role: reply.value.role };
}

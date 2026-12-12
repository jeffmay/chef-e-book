import { ensureBookMeta, SERVER_ORIGIN, setBookName, type RecipeBookId } from "@recipe-book/shared";
import { IndexeddbPersistence } from "y-indexeddb";
import * as Y from "yjs";
import {
  bookDatabaseName,
  legacyDatabaseNames,
  mergeLegacyBookData,
} from "./legacyBookMigration.ts";

/** A book's document, opened on its own. The caller must `dispose` it. */
export type LoadedBook = {
  doc: Y.Doc;
  /** Closes the database after any pending writes have been stored, and frees the document. */
  dispose: () => Promise<void>;
};

/**
 * Opens a book's document **without making it the open book**, so another book can be read from
 * (to import from it) or touched (to rename it) while a different one is on screen.
 *
 * Data an earlier build left in the separate `kitchenware-*` / `recipes-*` databases is merged in,
 * as when the book is opened normally, so a book that has not been opened since that change reads
 * the same here.
 *
 * Do not use this for the book that is open in this tab — use its live document. Two persistences
 * on one database do not see each other's writes until a reload, so this copy could be stale.
 */
export async function loadBookDoc(bookId: RecipeBookId): Promise<LoadedBook> {
  const doc = new Y.Doc();
  const persistence = new IndexeddbPersistence(bookDatabaseName(bookId), doc);
  try {
    await persistence.whenSynced;
    try {
      await mergeLegacyBookData(doc, bookId);
    } catch (e) {
      console.error("failed to migrate data from the legacy kitchenware/recipes databases: ", e);
    }
  } catch (e) {
    await persistence.destroy();
    doc.destroy();
    throw e;
  }
  return {
    doc,
    dispose: async () => {
      await persistence.destroy();
      doc.destroy();
    },
  };
}

/** Writes a new name into a book's own `book_meta`, whether or not that book is the open one. */
export async function writeBookName(bookId: RecipeBookId, name: string): Promise<void> {
  const { doc, dispose } = await loadBookDoc(bookId);
  try {
    ensureBookMeta(doc, { id: bookId, name });
    setBookName(doc, name);
  } finally {
    await dispose();
  }
}

function deleteDatabase(name: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.deleteDatabase(name);
    request.onsuccess = () => resolve();
    request.onerror = () => reject(request.error ?? new Error(`failed to delete ${name}`));
    // Another connection (another tab or window) still has it open. The browser finishes the delete
    // once that connection closes, but until then the data is not gone: report it, so the book stays
    // listed and the delete can be tried again.
    request.onblocked = () =>
      reject(new Error(`${name} is still open in another tab or window; close it and try again.`));
  });
}

/**
 * Deletes everything this device stores for a book: its document and the legacy databases an
 * earlier build kept. Close the book first — an open connection delays the delete.
 *
 * Known limitation: the deletes are started together and the call rejects on the first failure.
 * If another tab holds one of the legacy databases open, that delete is reported blocked and the
 * call rejects (so the book stays listed and the delete can be retried), but the book's own
 * database may already be gone. The legacy databases only ever held data that was merged into the
 * book's document on open, so what survives is a stale copy, never the only copy.
 */
export async function deleteBookDatabases(bookId: RecipeBookId): Promise<void> {
  if (typeof indexedDB === "undefined") return;
  await Promise.all([bookDatabaseName(bookId), ...legacyDatabaseNames(bookId)].map(deleteDatabase));
}

/**
 * Stores a book fetched from a server on this device, before it is opened: opening a book with no
 * content would write its own `book_meta` and default kitchenware, which would then clash with the
 * server's. Written with `SERVER_ORIGIN`, like every sync.
 */
export async function storeServerBook(bookId: RecipeBookId, update: Uint8Array): Promise<void> {
  const book = await loadBookDoc(bookId);
  try {
    Y.applyUpdate(book.doc, update, SERVER_ORIGIN);
  } finally {
    await book.dispose();
  }
}

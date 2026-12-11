/**
 * Transaction origins for Yjs writes that are not user edits.
 *
 * `Y.UndoManager` only tracks the `null` origin by default, so writes made with one of these
 * origins can never be undone — an Undo must not remove migrated data or the default kitchenware.
 */

/** Data copied in from an older storage layout (e.g. the pre-1a `kitchenware-*` / `recipes-*` docs). */
export const MIGRATION_ORIGIN = "migration" as const;

/**
 * Bookkeeping the app writes on the user's behalf rather than as an edit: initialising `book_meta`
 * and (later) seeding the default kitchenware.
 */
export const SETUP_ORIGIN = "setup" as const;

/**
 * What a sync server writes into a document itself: the access lists it mirrors into a book, a sync
 * failure it records on a user. Never a user's edit, so never undoable.
 */
export const SERVER_ORIGIN = "server" as const;

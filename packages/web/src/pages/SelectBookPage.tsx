import { useState, type FormEvent } from "react";
import type { ReadonlyDeep } from "type-fest";
import type { RecipeBookId } from "@recipe-book/shared";
import { AcceptOrCancelEditor } from "../components/accept_or_cancel_editor/AcceptOrCancelEditor.tsx";
import { EditActions } from "../components/edit_actions/EditActions.tsx";
import { DeleteBookModal } from "../components/delete_book_modal/DeleteBookModal.tsx";
import { EditButton } from "../components/row_actions/EditButton.tsx";
import { RemoveButton } from "../components/row_actions/RemoveButton.tsx";
import type { BookRegistryEntry } from "../storage/bookRegistry.ts";
import "./SelectBookPage.css";

type SelectBookPageProps = ReadonlyDeep<{
  /** The books on this device, in the order to show them. */
  books: BookRegistryEntry[];
  onOpen: (id: RecipeBookId) => void;
  onCreate: (name: string) => void;
  onRename: (id: RecipeBookId, name: string) => void | Promise<void>;
  onDelete: (id: RecipeBookId) => void | Promise<void>;
  /** Why something done before the picker showed (deleting the open book) failed, if it did. */
  error?: string | null;
  /** Who is using the device, and how to switch to someone else. */
  user?: { name: string; onSwitch: () => void };
}>;

export function SelectBookPage({
  books,
  onOpen,
  onCreate,
  onRename,
  onDelete,
  error = null,
  user,
}: SelectBookPageProps) {
  const [name, setName] = useState("");
  const [renamingId, setRenamingId] = useState<RecipeBookId | null>(null);
  const [renameDraft, setRenameDraft] = useState("");
  const [deleting, setDeleting] = useState<BookRegistryEntry | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  /** Runs a rename or delete, showing why it failed instead of dropping the rejection. */
  async function run(what: string, action: () => void | Promise<void>) {
    setActionError(null);
    try {
      await action();
    } catch (e) {
      setActionError(`Could not ${what}: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  function handleCreate(e: FormEvent) {
    e.preventDefault();
    const trimmed = name.trim();
    if (trimmed !== "") onCreate(trimmed);
  }

  function startRename(book: ReadonlyDeep<BookRegistryEntry>) {
    setRenamingId(book.id);
    setRenameDraft(book.name);
  }

  function acceptRename(book: ReadonlyDeep<BookRegistryEntry>) {
    const trimmed = renameDraft.trim();
    setRenamingId(null);
    if (trimmed !== "" && trimmed !== book.name) {
      void run(`rename "${book.name}"`, () => onRename(book.id, trimmed));
    }
  }

  return (
    <main className="select-book-page">
      <h1 className="page-title">{name || "Recipe Book"}</h1>
      {user !== undefined && (
        <p className="select-book-page__user">
          Cooking as {user.name}.{" "}
          <button type="button" className="select-book-page__switch-user" onClick={user.onSwitch}>
            Switch user
          </button>
        </p>
      )}

      {(actionError ?? error) !== null && (
        <p className="field-error" role="alert">
          {actionError ?? error}
        </p>
      )}

      {books.length > 0 && (
        <section className="book-list-section" aria-labelledby="book-list-heading">
          <h2 id="book-list-heading" className="book-list-heading">
            Your books
          </h2>
          <ul className="book-list">
            {books.map((book) => (
              <li key={book.id} className="book-row">
                {renamingId === book.id ? (
                  <AcceptOrCancelEditor
                    autoFocus
                    cancelLabel={`Cancel renaming ${book.name}`}
                    acceptLabel={`Accept new name for ${book.name}`}
                    onCancel={() => setRenamingId(null)}
                    onAccept={() => acceptRename(book)}
                  >
                    <input
                      className="book-rename-input"
                      type="text"
                      id={`book-rename-${book.id}`}
                      aria-label={`New name for ${book.name}`}
                      value={renameDraft}
                      onChange={(e) => setRenameDraft(e.target.value)}
                    />
                    <EditActions />
                  </AcceptOrCancelEditor>
                ) : (
                  <>
                    <EditButton
                      label={`Rename book ${book.name}`}
                      onClick={() => startRename(book)}
                    />
                    <button
                      type="button"
                      className="book-open"
                      aria-label={`Open book ${book.name}`}
                      onClick={() => onOpen(book.id)}
                    >
                      {book.name}
                    </button>
                  </>
                )}
                <RemoveButton
                  label={`Delete book ${book.name}`}
                  onClick={() => setDeleting({ ...book })}
                />
              </li>
            ))}
          </ul>
        </section>
      )}

      <p className="select-book-subtitle">
        {books.length > 0 ? "Or start a new book." : "Enter the name of your book to get started."}
      </p>
      <form className="select-book-form" onSubmit={handleCreate}>
        <label className="select-book-label" htmlFor="select-book-name">
          Book name
        </label>
        <input
          id="select-book-name"
          className="select-book-input"
          type="text"
          value={name}
          onChange={(e) => setName(e.target.value)}
          autoFocus={books.length === 0}
          autoComplete="off"
        />
        <button type="submit" className="select-book-submit" disabled={name.trim() === ""}>
          Create book
        </button>
      </form>

      {deleting !== null && (
        <DeleteBookModal
          bookName={deleting.name}
          onCancel={() => setDeleting(null)}
          onConfirm={() => {
            const book = deleting;
            setDeleting(null);
            void run(`delete "${book.name}"`, () => onDelete(book.id));
          }}
        />
      )}
    </main>
  );
}

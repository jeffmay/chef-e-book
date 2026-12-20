import type { ChangeEvent, ReactNode } from "react";
import type { BookRegistryEntry } from "../../storage/bookRegistry.ts";
import type { ReadonlyDeep } from "type-fest";
import { Modal } from "../modal/Modal.tsx";
import { keepOpen } from "./keepOpen.ts";

export type ImportSourceKind = "file" | "book" | "web";

export type ImportSourceStepProps = ReadonlyDeep<{
  title: string;
  sourceKind: ImportSourceKind;
  books: BookRegistryEntry[];
  loading: boolean;
  error: string | null;
  onSourceKindChange: (kind: ImportSourceKind) => void;
  onFile: (event: ChangeEvent<HTMLInputElement>) => void;
  onBook: (book: ReadonlyDeep<BookRegistryEntry>) => void;
  /** Closes the import, from a button: see `keepOpen`. */
  onClose: () => void;
}> & {
  /** What asks for a web page. Without it, that source is not offered. */
  readonly webForm?: ReactNode;
};

/** The first step: an export file, another book on this device, or a web page. */
export function ImportSourceStep({
  title,
  sourceKind,
  books,
  loading,
  error,
  onSourceKindChange,
  onFile,
  onBook,
  onClose,
  webForm,
}: ImportSourceStepProps) {
  return (
    <Modal
      title={title}
      onClose={keepOpen}
      buttons={{ cancel: { text: "Cancel", dangerous: false, onClick: onClose } }}
    >
      <div className="import-modal-body">
        <fieldset className="import-modal-fieldset">
          <legend>Where from?</legend>
          <label className="import-modal-choice">
            <input
              type="radio"
              name="import-source"
              id="import-source-file"
              checked={sourceKind === "file"}
              onChange={() => onSourceKindChange("file")}
            />
            From an export file
          </label>
          <label className="import-modal-choice">
            <input
              type="radio"
              name="import-source"
              id="import-source-book"
              checked={sourceKind === "book"}
              onChange={() => onSourceKindChange("book")}
            />
            From another book on this device
          </label>
          {webForm !== undefined && (
            <label className="import-modal-choice">
              <input
                type="radio"
                name="import-source"
                id="import-source-web"
                checked={sourceKind === "web"}
                onChange={() => onSourceKindChange("web")}
              />
              From a web page (URL)
            </label>
          )}
        </fieldset>

        {sourceKind === "file" ? (
          <div className="import-modal-field">
            <label htmlFor="import-file">Export file</label>
            <input
              id="import-file"
              type="file"
              accept=".json,application/json"
              aria-label="Export file"
              onChange={onFile}
            />
          </div>
        ) : sourceKind === "web" ? (
          webForm
        ) : books.length === 0 ? (
          <p>There are no other books on this device.</p>
        ) : (
          <ul className="import-modal-list" aria-label="Books on this device">
            {books.map((book) => (
              <li key={book.id}>
                <button
                  type="button"
                  className="import-modal-book"
                  disabled={loading}
                  aria-label={`Choose book ${book.name}`}
                  onClick={() => onBook(book)}
                >
                  {book.name}
                </button>
              </li>
            ))}
          </ul>
        )}
        {loading && <p role="status">Opening the book…</p>}
        {error !== null && (
          <p className="field-error" role="alert">
            {error}
          </p>
        )}
      </div>
    </Modal>
  );
}

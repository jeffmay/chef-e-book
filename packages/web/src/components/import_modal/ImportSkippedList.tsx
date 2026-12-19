import { AI_SKIPPED_LABEL_NAME, type SkippedRow } from "@recipe-book/shared";
import type { ReadonlyDeep } from "type-fest";
import "./ImportSkippedList.css";

export type ImportSkippedListProps = ReadonlyDeep<{
  rows: SkippedRow[];
  /** Whether the import has happened. */
  done: boolean;
}>;

function ingredientStatus(tagged: boolean, done: boolean): string {
  if (!tagged) return "already in your book, left untouched";
  return done ? `labelled "${AI_SKIPPED_LABEL_NAME}"` : `gets the label "${AI_SKIPPED_LABEL_NAME}"`;
}

/** What the model gave no answer about, and how each is marked to come back to. */
export function ImportSkippedList({ rows, done }: ImportSkippedListProps) {
  if (rows.length === 0) return null;
  return (
    <fieldset className="import-skipped-list">
      <legend>Skipped by AI ({rows.length})</legend>
      <p>
        The model did not answer about these. Ingredients are labelled "{AI_SKIPPED_LABEL_NAME}" and
        recipe text is imported as written, with a note.
      </p>
      <ul className="import-skipped-list-items">
        {rows.map((row) => (
          <li key={`${row.kind}-${row.id}`} className="import-skipped-list-item">
            {row.kind === "ingredient" ? (
              <>
                <strong>{row.name}</strong> — {ingredientStatus(row.tagged, done)}
              </>
            ) : (
              <>
                <strong>{row.recipe_title}</strong>:{" "}
                {row.kind === "block" ? row.text : "its ingredients were not grouped in containers"}
              </>
            )}
          </li>
        ))}
      </ul>
    </fieldset>
  );
}

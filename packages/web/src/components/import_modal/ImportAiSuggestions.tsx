import type { OrganizeRow, SuggestionEdit } from "@recipe-book/shared";
import type { ReadonlyDeep } from "type-fest";
import { EditButton } from "../row_actions/EditButton.tsx";
import { ImportAiSuggestionEditor } from "./ImportAiSuggestionEditor.tsx";
import "./ImportAiSuggestions.css";

export type ImportAiSuggestionsProps = ReadonlyDeep<{
  rows: OrganizeRow[];
  /** The `suggestion_id`s turned down. */
  rejected: ReadonlySet<string>;
  /** The ingredients the book or the file already has. */
  existingNames: string[];
  /** Whether rows of recipes are imported too, which is where a merge keeps its note. */
  hasRecipes: boolean;
  /** The `suggestion_id` whose editor is open. */
  editing: string | null;
  onEditingChange: (suggestionId: string | null) => void;
  onToggle: (suggestionId: string) => void;
  onEdit: (suggestionId: string, edit: SuggestionEdit, includeShared: boolean) => void;
}>;

/** What the model suggested, each accepted unless unticked, and each open to change. */
export function ImportAiSuggestions({
  rows,
  rejected,
  existingNames,
  hasRecipes,
  editing,
  onEditingChange,
  onToggle,
  onEdit,
}: ImportAiSuggestionsProps) {
  if (rows.length === 0) return <p>The AI had no suggestions.</p>;
  const proposedNames = rows.filter((row) => row.new_target).map((row) => row.target_name);
  return (
    <fieldset className="import-ai-suggestions">
      <legend>AI suggestions</legend>
      <ul className="import-ai-suggestions-list">
        {rows.map((row) => (
          <li key={row.suggestion_id} className="import-ai-suggestions-row">
            {editing === row.suggestion_id ? (
              <ImportAiSuggestionEditor
                row={row}
                existingNames={existingNames}
                proposedNames={proposedNames}
                onCancel={() => onEditingChange(null)}
                onAccept={(edit, includeShared) => {
                  onEdit(row.suggestion_id, edit, includeShared);
                  onEditingChange(null);
                }}
              />
            ) : (
              <>
                <div className="import-ai-suggestions-line">
                  <EditButton
                    label={`Edit suggestion for ${row.child_name}`}
                    onClick={() => onEditingChange(row.suggestion_id)}
                  />
                  <label className="import-ai-suggestions-choice">
                    <input
                      type="checkbox"
                      id={`import-ai-suggestion-${row.suggestion_id}`}
                      checked={row.applies && !rejected.has(row.suggestion_id)}
                      disabled={!row.applies}
                      onChange={() => onToggle(row.suggestion_id)}
                    />
                    <span>
                      {row.action === "merge" ? "Merge " : "Put "}
                      <strong>{row.child_name}</strong>
                      {row.action === "merge" ? " into " : " under "}
                      <strong>{row.target_name}</strong>
                      {row.new_target && " (new)"}
                    </span>
                  </label>
                </div>
                {hasRecipes && row.note !== undefined && (
                  <small>Recipes keep the note "{row.note}".</small>
                )}
                {row.reason !== undefined && <small>{row.reason}</small>}
              </>
            )}
          </li>
        ))}
      </ul>
    </fieldset>
  );
}

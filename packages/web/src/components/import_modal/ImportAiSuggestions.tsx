import type {
  ContainerChangeRow,
  InstructionChangeRow,
  OrganizeRow,
  SuggestionEdit,
} from "@recipe-book/shared";
import type { ReadonlyDeep } from "type-fest";
import { humanizeSeconds } from "../duration/humanizeSeconds.ts";
import { EditButton } from "../row_actions/EditButton.tsx";
import { ImportAiSuggestionEditor } from "./ImportAiSuggestionEditor.tsx";
import "./ImportAiSuggestions.css";

export type ImportAiSuggestionsProps = ReadonlyDeep<{
  rows: OrganizeRow[];
  instructionRows: InstructionChangeRow[];
  containerRows: ContainerChangeRow[];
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

function stepSummary(step: ReadonlyDeep<InstructionChangeRow["steps"][number]>): string {
  return [
    step.instruction,
    step.ingredient_names.join(", "),
    step.equipment_name,
    step.duration_seconds === undefined ? "" : humanizeSeconds(step.duration_seconds),
  ]
    .filter(Boolean)
    .join(" · ");
}

/** What the model suggested, each accepted unless unticked; ingredient changes are open to edit. */
export function ImportAiSuggestions({
  rows,
  instructionRows,
  containerRows,
  rejected,
  existingNames,
  hasRecipes,
  editing,
  onEditingChange,
  onToggle,
  onEdit,
}: ImportAiSuggestionsProps) {
  if (rows.length === 0 && instructionRows.length === 0 && containerRows.length === 0) {
    return <p>The AI had no suggestions.</p>;
  }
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
        {containerRows.map((row) => (
          <li key={row.suggestion_id} className="import-ai-suggestions-row">
            <label className="import-ai-suggestions-choice">
              <input
                type="checkbox"
                id={`import-ai-suggestion-${row.suggestion_id}`}
                checked={!rejected.has(row.suggestion_id)}
                onChange={() => onToggle(row.suggestion_id)}
              />
              <span>
                <strong>{row.recipe_title}</strong>: group in{" "}
                <strong>
                  {row.descriptor === ""
                    ? row.container_name
                    : `${row.container_name} — ${row.descriptor}`}
                </strong>
              </span>
            </label>
            <ul className="import-ai-suggestions-steps">
              {row.ingredient_names.map((name, i) => (
                <li key={i}>{name}</li>
              ))}
            </ul>
          </li>
        ))}
        {instructionRows.map((row) => (
          <li key={row.suggestion_id} className="import-ai-suggestions-row">
            <label className="import-ai-suggestions-choice">
              <input
                type="checkbox"
                id={`import-ai-suggestion-${row.suggestion_id}`}
                checked={!rejected.has(row.suggestion_id)}
                onChange={() => onToggle(row.suggestion_id)}
              />
              <span>
                <strong>{row.recipe_title}</strong>: {row.text}
              </span>
            </label>
            <ul className="import-ai-suggestions-steps">
              {row.steps.map((step, i) => (
                <li key={i}>{stepSummary(step)}</li>
              ))}
            </ul>
          </li>
        ))}
      </ul>
    </fieldset>
  );
}

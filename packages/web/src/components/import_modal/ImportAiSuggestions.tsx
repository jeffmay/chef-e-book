import type { ParentChangeRow } from "@recipe-book/shared";
import type { ReadonlyDeep } from "type-fest";
import "./ImportAiSuggestions.css";

export type ImportAiSuggestionsProps = ReadonlyDeep<{
  rows: ParentChangeRow[];
  /** The `suggestion_id`s turned down. */
  rejected: ReadonlySet<string>;
  onToggle: (suggestionId: string) => void;
}>;

/** What the model suggested, each accepted unless unticked. */
export function ImportAiSuggestions({ rows, rejected, onToggle }: ImportAiSuggestionsProps) {
  if (rows.length === 0) return <p>The AI had no suggestions.</p>;
  return (
    <fieldset className="import-ai-suggestions">
      <legend>AI suggestions</legend>
      <ul className="import-ai-suggestions-list">
        {rows.map((row) => (
          <li key={row.suggestion_id} className="import-ai-suggestions-row">
            <label className="import-ai-suggestions-choice">
              <input
                type="checkbox"
                id={`import-ai-suggestion-${row.suggestion_id}`}
                checked={row.applies && !rejected.has(row.suggestion_id)}
                disabled={!row.applies}
                onChange={() => onToggle(row.suggestion_id)}
              />
              <span>
                Put <strong>{row.child_name}</strong> under <strong>{row.parent_name}</strong>
                {row.new_parent && " (new)"}
              </span>
            </label>
            {row.reason !== undefined && <small>{row.reason}</small>}
          </li>
        ))}
      </ul>
    </fieldset>
  );
}

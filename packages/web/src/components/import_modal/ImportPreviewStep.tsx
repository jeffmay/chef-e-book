import {
  type ContainerChangeRow,
  type ImportPlan,
  type InstructionChangeRow,
  isEmptyImportPlan,
  type OrganizeRow,
  type RecipeMatchAction,
  type SkippedRow,
  type SuggestionEdit,
  summarizeImportPlan,
} from "@recipe-book/shared";
import { useState } from "react";
import { ImportAiSuggestions } from "./ImportAiSuggestions.tsx";
import { ImportSkippedList } from "./ImportSkippedList.tsx";
import { ACTION_TEXT, actionText, MATCH_ACTIONS, matchActionOf } from "./importText.ts";
import type { ReadonlyDeep } from "type-fest";
import { Modal } from "../modal/Modal.tsx";
import { keepOpen } from "./keepOpen.ts";

export type ImportPreviewStepProps = ReadonlyDeep<{
  title: string;
  plan: ImportPlan | null;
  hasKitchenware: boolean;
  overwriteKitchenware: boolean;
  suggestionRows: OrganizeRow[] | null;
  instructionRows: InstructionChangeRow[];
  containerRows: ContainerChangeRow[];
  skippedRows: SkippedRow[];
  rejected: Set<string>;
  existingNames: string[];
  hasRecipes: boolean;
  onMatch: RecipeMatchAction;
  recipeActions: Record<string, RecipeMatchAction>;
  onOverwriteChange: (overwrite: boolean) => void;
  onToggleSuggestion: (id: string) => void;
  onEditSuggestion: (id: string, edit: SuggestionEdit, includeShared: boolean) => void;
  onRecipeActionChange: (id: string, action: RecipeMatchAction) => void;
  onBack: () => void;
  onImport: () => void;
  /** Closes the import, from a button: see `keepOpen`. */
  onClose: () => void;
}>;

/** What the import would do, with a choice for each recipe the book has and each AI suggestion. */
export function ImportPreviewStep({
  title,
  plan,
  hasKitchenware,
  overwriteKitchenware,
  suggestionRows,
  instructionRows,
  containerRows,
  skippedRows,
  rejected,
  existingNames,
  hasRecipes,
  onMatch,
  recipeActions,
  onOverwriteChange,
  onToggleSuggestion,
  onEditSuggestion,
  onRecipeActionChange,
  onBack,
  onImport,
  onClose,
}: ImportPreviewStepProps) {
  const [editing, setEditing] = useState<string | null>(null);
  const summary = plan === null ? null : summarizeImportPlan(plan, "preview");
  const recipeRows = plan?.rows.filter((r) => r.entity === "recipe") ?? [];
  const otherRows = plan?.rows.filter((r) => r.entity !== "recipe") ?? [];
  const empty = plan === null || isEmptyImportPlan(plan);
  return (
    <Modal
      title={title}
      onClose={keepOpen}
      buttons={{
        back: {
          text: "Back",
          dangerous: false,
          onClick: onBack,
        },
        import: {
          text: "Import",
          dangerous: false,
          // A change still open would be left behind
          disabled: empty || editing !== null,
          onClick: onImport,
        },
        cancel: { text: "Cancel", dangerous: false, onClick: onClose },
      }}
    >
      <div className="import-modal-body">
        {hasKitchenware && (
          <div className="import-modal-field">
            <label className="import-modal-choice">
              <input
                type="checkbox"
                id="import-overwrite-kitchenware"
                checked={overwriteKitchenware}
                onChange={(e) => onOverwriteChange(e.target.checked)}
              />
              Overwrite my kitchenware with the file's versions
            </label>
            <small>
              Replaces the name, labels and parent (and an ingredient's default amount) of
              ingredients and containers the book already has. Leave it unticked to keep yours.
            </small>
          </div>
        )}
        {suggestionRows !== null && (
          <ImportAiSuggestions
            rows={suggestionRows}
            instructionRows={instructionRows}
            containerRows={containerRows}
            rejected={rejected}
            existingNames={existingNames}
            hasRecipes={hasRecipes}
            editing={editing}
            onEditingChange={setEditing}
            onToggle={onToggleSuggestion}
            onEdit={onEditSuggestion}
          />
        )}
        <ImportSkippedList rows={skippedRows} done={false} />
        {summary !== null && (
          <>
            <p className="import-modal-summary" role="status">
              {summary.message}
            </p>
            {summary.warnings.map((warning) => (
              <p key={warning} className="field-error">
                {warning}
              </p>
            ))}
          </>
        )}
        {recipeRows.length > 0 && (
          <ul className="import-modal-list" aria-label="Recipes">
            {recipeRows.map((row) => (
              <li key={row.incoming_id} className="import-modal-row">
                <span className="import-modal-row-name">{row.name}</span>
                {row.recipe_match !== undefined ? (
                  <select
                    id={`import-recipe-action-${row.incoming_id}`}
                    aria-label={`What to do with ${row.name}`}
                    value={recipeActions[row.incoming_id] ?? onMatch}
                    onChange={(e) =>
                      onRecipeActionChange(row.incoming_id, matchActionOf(e.target.value))
                    }
                  >
                    {MATCH_ACTIONS.map((action) => (
                      <option key={action} value={action}>
                        {ACTION_TEXT[action]}
                      </option>
                    ))}
                  </select>
                ) : (
                  <span className="import-modal-row-status">{actionText(row)}</span>
                )}
              </li>
            ))}
          </ul>
        )}
        {otherRows.length > 0 && (
          <details>
            <summary>Ingredients and other items ({otherRows.length})</summary>
            <ul className="import-modal-list" aria-label="Other items">
              {otherRows.map((row, i) => (
                <li key={`${row.entity}-${row.incoming_id}-${i}`} className="import-modal-row">
                  <span className="import-modal-row-name">
                    {row.name} <small>({row.entity})</small>
                  </span>
                  <span className="import-modal-row-status">{actionText(row)}</span>
                </li>
              ))}
            </ul>
          </details>
        )}
      </div>
    </Modal>
  );
}

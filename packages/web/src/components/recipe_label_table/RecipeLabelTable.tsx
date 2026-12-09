import type { Recipe, RecipeLabel, RecipeLabelId } from "@recipe-book/shared";
import { useMemo, useRef, useState } from "react";
import type { ReadonlyDeep } from "type-fest";
import { Modal } from "../modal/Modal.tsx";
import "./RecipeLabelTable.css";

export type RecipeLabelTableProps = ReadonlyDeep<{
  labels: readonly RecipeLabel[];
  /** The book's recipes, to count how many carry each label. */
  recipes: readonly Recipe[];
  /**
   * Deletes the labels, taking them off every recipe that carries them. The table asks for
   * confirmation first, and clears its selection afterwards.
   */
  onDelete: (label_ids: readonly RecipeLabelId[]) => void;
}>;

/**
 * A collapsible list of the book's `key:value` recipe labels with a bulk "Delete". Labels are
 * made while editing a recipe, so this is where the ones nothing needs any more are cleared out.
 * Renders nothing while the book has no recipe labels.
 */
export function RecipeLabelTable({ labels, recipes, onDelete }: RecipeLabelTableProps) {
  const [expanded, setExpanded] = useState(false);
  const [selectedIds, setSelectedIds] = useState<ReadonlySet<RecipeLabelId>>(new Set());
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);
  const deleteBtnRef = useRef<HTMLButtonElement>(null);

  // Labels deleted elsewhere (another device, an undo) drop out of the selection by themselves.
  const selected = labels.filter((l) => selectedIds.has(l.id));
  const selectedLabelIds = selected.map((l) => l.id);
  const allSelected = labels.length > 0 && selected.length === labels.length;

  /** Recipes carrying each label, by label id. */
  const recipeCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const recipe of recipes) {
      for (const id of new Set(recipe.labels ?? [])) {
        counts.set(id, (counts.get(id) ?? 0) + 1);
      }
    }
    return counts;
  }, [recipes]);

  const affectedRecipes = useMemo(
    () =>
      showDeleteConfirm
        ? recipes.filter((r) => (r.labels ?? []).some((id) => selectedIds.has(id)))
        : [],
    [showDeleteConfirm, recipes, selectedIds],
  );

  if (labels.length === 0) return null;

  function toggle(id: RecipeLabelId): void {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  function toggleAll(): void {
    setSelectedIds(allSelected ? new Set() : new Set(labels.map((l) => l.id)));
  }

  function handleDeleteConfirm(): void {
    onDelete(selectedLabelIds);
    setSelectedIds(new Set());
    setShowDeleteConfirm(false);
  }

  function handleDeleteCancel(): void {
    setShowDeleteConfirm(false);
    deleteBtnRef.current?.focus();
  }

  return (
    <section className="recipe-label-table-section">
      <button
        type="button"
        className="recipe-label-table-toggle"
        onClick={() => setExpanded((v) => !v)}
        aria-expanded={expanded}
        aria-controls="recipe-label-table-panel"
      >
        <span className="recipe-label-table-toggle-icon" aria-hidden>
          {expanded ? "▼" : "▶"}
        </span>
        Recipe labels
        <span className="recipe-label-table-count">{labels.length}</span>
      </button>

      {expanded && (
        <div className="recipe-label-table-panel" id="recipe-label-table-panel">
          {selected.length > 0 && (
            <div
              className="recipe-label-table-bulk-bar"
              role="region"
              aria-label="Recipe label bulk actions"
            >
              <button
                type="button"
                className="recipe-label-table-bulk-btn"
                onClick={() => setSelectedIds(new Set())}
              >
                Clear
              </button>
              <span className="recipe-label-table-bulk-count">{selected.length} selected</span>
              <button
                ref={deleteBtnRef}
                type="button"
                className="recipe-label-table-bulk-btn"
                onClick={() => setShowDeleteConfirm(true)}
                aria-label="Delete selected recipe labels"
              >
                Delete
              </button>
            </div>
          )}

          {showDeleteConfirm && (
            <Modal
              title={`Delete ${selected.length} recipe label${selected.length !== 1 ? "s" : ""}?`}
              ariaLabel="Confirm delete recipe labels"
              buttons={{
                cancel: {
                  text: "↩ Cancel",
                  dangerous: false,
                  onClick: handleDeleteCancel,
                  ariaLabel: "Cancel delete",
                },
                delete: {
                  text: "✔︎ Delete",
                  dangerous: true,
                  onClick: handleDeleteConfirm,
                  ariaLabel: "Confirm delete",
                },
              }}
              onEnterClickId="cancel"
              onClose={() => {
                handleDeleteCancel();
                return true;
              }}
            >
              {affectedRecipes.length > 0 ? (
                <>
                  <p className="recipe-label-table-delete-subtitle">
                    {affectedRecipes.length} recipe{affectedRecipes.length !== 1 ? "s" : ""} will
                    lose {selected.length !== 1 ? "these labels" : "this label"}:
                  </p>
                  <ul className="recipe-label-table-delete-list">
                    {affectedRecipes.map((recipe) => (
                      <li key={recipe.id}>{recipe.title}</li>
                    ))}
                  </ul>
                </>
              ) : (
                <p className="recipe-label-table-delete-subtitle">
                  No recipes carry {selected.length !== 1 ? "these labels" : "this label"}.
                </p>
              )}
            </Modal>
          )}

          <table className="recipe-label-table-table" aria-label="Recipe label list">
            <thead>
              <tr>
                <th className="recipe-label-table-th recipe-label-table-th--select">
                  <input
                    type="checkbox"
                    checked={allSelected}
                    ref={(el) => {
                      if (el) el.indeterminate = selected.length > 0 && !allSelected;
                    }}
                    onChange={toggleAll}
                    id="recipe-label-table-select-all"
                    aria-label="Select all recipe labels"
                  />
                </th>
                <th className="recipe-label-table-th">Label</th>
                <th className="recipe-label-table-th recipe-label-table-th--recipes">Recipes</th>
              </tr>
            </thead>
            <tbody>
              {labels.map((label) => (
                <tr
                  key={label.id}
                  className={`recipe-label-table-row${selectedIds.has(label.id) ? " recipe-label-table-row--selected" : ""}`}
                >
                  <td className="recipe-label-table-td recipe-label-table-td--select">
                    <input
                      type="checkbox"
                      checked={selectedIds.has(label.id)}
                      onChange={() => toggle(label.id)}
                      id={`recipe-label-table-select-${label.id}`}
                      aria-label={`Select recipe label ${label.name}`}
                    />
                  </td>
                  <td className="recipe-label-table-td">{label.name}</td>
                  <td className="recipe-label-table-td recipe-label-table-td--recipes">
                    {recipeCounts.get(label.id) ?? 0}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

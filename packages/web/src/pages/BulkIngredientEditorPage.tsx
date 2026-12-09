import type { KitchenwareKind, KitchenwareLabelId } from "@recipe-book/shared";
import {
  describeNameClash,
  findOrCreateLabel,
  findRecipesUsingIngredients,
  IngredientId,
  loadId,
  type Measurement,
} from "@recipe-book/shared";
import { useState } from "react";
import { MeasurementEditor } from "../components/measurement/MeasurementEditor.tsx";
import {
  IngredientsTable,
  type ExternalLabelFilter,
} from "../components/ingredients_table/IngredientsTable.tsx";
import { LabelEditor } from "../components/ingredients_table/LabelEditor.tsx";
import { LabelTable } from "../components/ingredients_table/LabelTable.tsx";
import { ExportNotice } from "../components/export_notice/ExportNotice.tsx";
import { ImportModal } from "../components/import_modal/ImportModal.tsx";
import { useBookDoc } from "../contexts/docContext.ts";
import { useBookExport } from "../hooks/useBookExport.ts";
import { useIngredientStore } from "../hooks/useIngredientStore.ts";
import { useLabelStore } from "../hooks/useLabelStore.ts";
import { useRecipeStore } from "../hooks/useRecipeStore.ts";
import "./BulkIngredientEditorPage.css";

const ingredientKinds: ReadonlySet<KitchenwareKind> = new Set(["ingredient"]);

// ---------------------------------------------------------------------------
// Add-ingredient form state
// ---------------------------------------------------------------------------

const DEFAULT_MEASUREMENT = {
  value: { numerator: 1, denominator: 1 },
  unit: "cup",
} as const satisfies Measurement;

interface AddFormState {
  name: string;
  measurement_value: Measurement;
  labels: readonly string[];
  parent_id: string;
}

const EMPTY_ADD_FORM = {
  name: "",
  measurement_value: DEFAULT_MEASUREMENT,
  labels: [],
  parent_id: "",
} as const satisfies AddFormState;

// ---------------------------------------------------------------------------
// Component
// ---------------------------------------------------------------------------

export function BulkIngredientEditorPage() {
  const { doc } = useBookDoc();
  const { exportIngredientsFile, summary: exportSummary, dismissSummary } = useBookExport();

  const {
    ingredients,
    nameClash: ingredientNameClash,
    duplicateIds,
    createIngredient,
    renameIngredient,
    addLabels,
    deleteIngredients,
    removeLabels,
    setLabels,
    setMeasurementValue,
    setParent,
  } = useIngredientStore();

  const { recipes } = useRecipeStore();

  const {
    labels,
    nameClash: labelNameClash,
    renameLabel,
    deleteLabels,
    mergeLabels,
  } = useLabelStore();

  const [showAddForm, setShowAddForm] = useState(false);
  const [showImport, setShowImport] = useState(false);
  const [addForm, setAddForm] = useState<AddFormState>(EMPTY_ADD_FORM);
  const [externalLabelFilter, setExternalLabelFilter] = useState<ExternalLabelFilter | undefined>(
    undefined,
  );

  /** The message to show when `name` is taken by another ingredient, or `undefined` if it is free. */
  function ingredientNameError(id: IngredientId | undefined, name: string): string | undefined {
    const clash = ingredientNameClash(name, id);
    return clash === undefined ? undefined : describeNameClash("ingredient", clash);
  }

  function labelNameError(
    name: string,
    exclude: readonly KitchenwareLabelId[],
  ): string | undefined {
    const clash = labelNameClash(name, exclude);
    return clash === undefined ? undefined : describeNameClash("label", clash);
  }

  const addNameError =
    addForm.name.trim() === "" ? undefined : ingredientNameError(undefined, addForm.name.trim());

  function resolveLabelNames(labelNames: readonly string[]): readonly KitchenwareLabelId[] {
    return labelNames.map((name) => findOrCreateLabel(doc, name, ingredientKinds));
  }

  function handleAddSubmit(e: { preventDefault(): void }): void {
    e.preventDefault();
    const labelName = addForm.name.trim();
    if (labelName === "" || addNameError !== undefined) return;
    const labelNames = addForm.labels;
    const input: {
      name: string;
      default_measurement_value: Measurement;
      label_names: readonly string[];
      parent_id?: IngredientId;
    } = {
      name: labelName,
      default_measurement_value: addForm.measurement_value,
      label_names: labelNames,
    };
    if (addForm.parent_id !== "") {
      input.parent_id = loadId(IngredientId, addForm.parent_id);
    }
    createIngredient(input);
    setAddForm(EMPTY_ADD_FORM);
    setShowAddForm(false);
  }

  function handleSetLabels(id: IngredientId, labelNames: readonly string[]): void {
    setLabels(id, resolveLabelNames(labelNames));
  }

  function handleAddLabels(ids: readonly IngredientId[], labelNames: readonly string[]): void {
    addLabels(ids, resolveLabelNames(labelNames));
  }

  function handleRemoveLabels(ids: readonly IngredientId[], labelNames: readonly string[]): void {
    const removeIds = labelNames
      .map((name) => labels.find((l) => l.name === name)?.id)
      .filter((id) => id !== undefined);
    if (removeIds.length > 0) {
      removeLabels(ids, removeIds);
    }
  }

  function handleSetParent(id: IngredientId, parent_id: IngredientId | undefined): void {
    setParent([id], parent_id);
  }

  function handleFilterAll(labelIds: readonly KitchenwareLabelId[]): void {
    if (labelIds.length === 0) {
      setExternalLabelFilter(undefined);
    } else {
      setExternalLabelFilter({ label_ids: labelIds, mode: "all" });
    }
  }

  function handleFilterAny(labelIds: readonly KitchenwareLabelId[]): void {
    if (labelIds.length === 0) {
      setExternalLabelFilter(undefined);
    } else {
      setExternalLabelFilter({ label_ids: labelIds, mode: "any" });
    }
  }

  return (
    <main className="bulk-ingredient-editor-page">
      <h1 className="page-title">Ingredients</h1>

      {/* Add ingredient form */}
      {showAddForm && (
        <form
          className="bulk-ingredient-editor-add-form"
          onSubmit={handleAddSubmit}
          aria-label="Add ingredient"
        >
          <h2 className="bulk-ingredient-editor-add-title">New Ingredient</h2>
          <label className="bulk-ingredient-editor-add-label field-row">
            <span className="field-row-label">Name</span>
            <input
              className="bulk-ingredient-editor-add-input"
              type="text"
              value={addForm.name}
              onChange={(e) => setAddForm((f) => ({ ...f, name: e.target.value }))}
              required
              id="bulk-ingredient-editor-add-name"
              aria-label="New ingredient name"
              aria-invalid={addNameError !== undefined}
              autoFocus
            />
          </label>
          {addNameError !== undefined && (
            <p className="field-error" role="alert">
              {addNameError}
            </p>
          )}
          <label className="bulk-ingredient-editor-add-label field-row">
            <span className="field-row-label">Default measurement</span>
            <MeasurementEditor
              value={addForm.measurement_value}
              onCommit={(value) => setAddForm((f) => ({ ...f, measurement_value: value }))}
            />
          </label>
          <label className="bulk-ingredient-editor-add-label field-row">
            <span className="field-row-label">Labels</span>
            <LabelEditor
              selectedLabelNames={addForm.labels}
              allLabelNames={labels.map((l) => l.name)}
              ariaLabel="New ingredient labels"
              placeholder="Add labels…"
              onChange={(names) => setAddForm((f) => ({ ...f, labels: names }))}
            />
          </label>
          <label className="bulk-ingredient-editor-add-label field-row">
            <span className="field-row-label">Parent ingredient</span>
            <select
              className="bulk-ingredient-editor-add-select"
              value={addForm.parent_id}
              onChange={(e) => setAddForm((f) => ({ ...f, parent_id: e.target.value }))}
              id="bulk-ingredient-editor-add-parent"
              aria-label="New ingredient parent"
            >
              <option value="">— None —</option>
              {ingredients.map((i) => (
                <option key={i.id} value={i.id}>
                  {i.name}
                </option>
              ))}
            </select>
          </label>
          <div className="bulk-ingredient-editor-add-actions">
            <button
              type="submit"
              disabled={addForm.name.trim() === "" || addNameError !== undefined}
            >
              Add
            </button>
            <button
              type="button"
              onClick={() => {
                setShowAddForm(false);
                setAddForm(EMPTY_ADD_FORM);
              }}
            >
              Cancel
            </button>
          </div>
        </form>
      )}

      {/* Actions bar */}
      <div className="bulk-ingredient-editor-actions">
        <button
          className="bulk-ingredient-editor-add-btn"
          onClick={() => setShowAddForm((v) => !v)}
          aria-label="Add new ingredient"
        >
          + New ingredient
        </button>
        <button
          className="bulk-ingredient-editor-export-btn"
          onClick={() => exportIngredientsFile("all")}
          aria-label="Export all ingredients"
        >
          Export all
        </button>
        <button
          className="bulk-ingredient-editor-import-btn"
          onClick={() => setShowImport(true)}
          aria-label="Import ingredients"
        >
          Import
        </button>
      </div>
      {showImport && <ImportModal scope="ingredients" onClose={() => setShowImport(false)} />}
      {exportSummary !== null && (
        <ExportNotice summary={exportSummary} onDismiss={dismissSummary} />
      )}

      {/* Label table (expandable) */}
      <LabelTable
        labels={labels}
        ingredients={ingredients}
        onFilterAll={handleFilterAll}
        onFilterAny={handleFilterAny}
        onDelete={(ids) => deleteLabels(ids)}
        onMerge={mergeLabels}
        onRename={renameLabel}
        nameError={labelNameError}
      />

      {/* Ingredient table */}
      <IngredientsTable
        ingredients={ingredients}
        labels={labels}
        {...(externalLabelFilter !== undefined && { external_label_filter: externalLabelFilter })}
        nameError={ingredientNameError}
        duplicateIds={duplicateIds}
        onExport={exportIngredientsFile}
        onDelete={deleteIngredients}
        recipesUsing={(ids) => findRecipesUsingIngredients(recipes, ids).map((r) => r.title)}
        onRename={renameIngredient}
        onSetMeasurementValue={(id, value) => setMeasurementValue([id], value)}
        onSetLabels={handleSetLabels}
        onSetParent={handleSetParent}
        onAddLabels={handleAddLabels}
        onRemoveLabels={handleRemoveLabels}
        onBulkSetMeasurementValue={setMeasurementValue}
        onBulkSetParent={setParent}
      />
    </main>
  );
}

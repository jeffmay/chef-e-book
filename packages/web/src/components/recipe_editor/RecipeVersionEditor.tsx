import type { AnyCompanion, IngredientId, KitchenwareLabel } from "@recipe-book/shared";
import {
  addFractions,
  assertDefined,
  collectIngredientItems,
  ContainerId,
  type ContainerItem,
  EquipmentId,
  formatFraction,
  type Fraction,
  Ingredient,
  type IngredientItem,
  type Instruction,
  loadId,
  type Measurement,
  MeasurementUnit,
  randomId,
  removeSectionItemsById,
  type Section,
  type SectionItem,
  SectionItemId,
  type TextBlock,
  unitType,
} from "@recipe-book/shared";
import isEqual from "lodash/isEqual";
import type { TreeNode } from "primereact/treenode";
import { useId, useEffect, useMemo, useRef, useState } from "react";
import type { ReadonlyDeep } from "type-fest";
import { useIngredientStore } from "../../hooks/useIngredientStore.ts";
import { useLabelStore } from "../../hooks/useLabelStore.ts";
import { DurationEditor } from "../duration/DurationEditor.tsx";
import { AcceptOrCancelEditor } from "../accept_or_cancel_editor/AcceptOrCancelEditor.tsx";
import { EditActions } from "../edit_actions/EditActions.tsx";
import { InfoTip } from "../info_tip/InfoTip.tsx";
import { IngredientSelector } from "../ingredients_table/IngredientSelector.tsx";
import { MeasurementEditor } from "../measurement/MeasurementEditor.tsx";
import { EditButton } from "../row_actions/EditButton.tsx";
import { RemoveButton } from "../row_actions/RemoveButton.tsx";
import { buildInstructionIngredientTree } from "./buildInstructionIngredientTree.ts";
import { COMMON_CONTAINERS } from "./containers.ts";
import {
  containerDisplayName,
  containerSummaryDetails,
  instructionSummaryDetails,
  instructionSummaryName,
  mergeContainerDraft,
  mergeInstructionDraft,
  mergeTextBlockDraft,
  revertIngredientItem,
} from "./drafts.ts";
import { COMMON_EQUIPMENT } from "./equipment.ts";
import { InstructionIngredientSelector } from "./InstructionIngredientSelector.tsx";
import {
  type PendingSectionEdits,
  PendingSectionEditsContext,
  usePendingEdit,
} from "./pendingEdits.ts";
import "../../pages/RecipeEditorPage.css";
import "./RecipeVersionEditor.css";

// ---------------------------------------------------------------------------
// Helper: heading level for section depth
// ---------------------------------------------------------------------------

type HeadingLevel = "h2" | "h3" | "h4" | "h5" | "h6";

function headingForDepth(depth: number): HeadingLevel {
  const levels: HeadingLevel[] = ["h2", "h3", "h4", "h5", "h6"];
  return levels[Math.min(depth - 1, levels.length - 1)] ?? "h6";
}

// ---------------------------------------------------------------------------
// Helper: compute totals per ingredient per unit from sections
// ---------------------------------------------------------------------------

type ComputedIngredientTotal = ReadonlyDeep<{
  ingredient_id: IngredientId;
  name: string;
  amounts: Measurement[];
}>;

function computeIngredientTotals(
  sections: ReadonlyDeep<Section[]>,
  allIngredients: ReadonlyDeep<Ingredient[]>,
): ComputedIngredientTotal[] {
  const items = collectIngredientItems(sections);
  const grouped = new Map<IngredientId, Map<MeasurementUnit, Fraction>>();

  for (const item of items) {
    if (!grouped.has(item.ingredient_id)) {
      grouped.set(item.ingredient_id, new Map());
    }
    if (item.customAmount !== undefined) {
      const unitMap = grouped.get(item.ingredient_id)!;
      const existing = unitMap.get(item.customAmount.unit);
      unitMap.set(
        item.customAmount.unit,
        existing !== undefined
          ? addFractions(existing, item.customAmount.value)
          : item.customAmount.value,
      );
    }
  }

  return [...grouped.entries()].map(([id, unitMap]) => {
    const ingredient = allIngredients.find((i) => i.id === id);
    return {
      ingredient_id: id,
      name: ingredient?.name ?? id,
      amounts: [...unitMap.entries()].map(([unit, value]) => ({ unit, value })),
    };
  });
}

// ---------------------------------------------------------------------------
// Helper: compute the amount of an ingredient
// ---------------------------------------------------------------------------

export function computeAmountOrDefault(
  item: ReadonlyDeep<IngredientItem>,
  allIngredients: ReadonlyDeep<Ingredient[]>,
): Measurement {
  if (item.customAmount) return item.customAmount;
  const ingredient = getByIdOrThrow(Ingredient, allIngredients, item.ingredient_id);
  return ingredient.default_measurement_value;
}

export function getByIdOrThrow<A extends ReadonlyDeep<V[]>, V extends { id: string }>(
  companion: AnyCompanion<V>,
  values: A,
  id: V["id"],
): A[number] {
  const found = values.find((v) => v.id === id);
  assertDefined(found, `Could not find ${companion.name} by id=${id}`);
  return found;
}

// ---------------------------------------------------------------------------
// Unit display labels
// ---------------------------------------------------------------------------

function formatAmount(value: ReadonlyDeep<Fraction>, unit: MeasurementUnit): string {
  return `${formatFraction(value)} ${MeasurementUnit.display[unit]}`;
}

// ---------------------------------------------------------------------------
// Exported helpers (also tested directly)
// ---------------------------------------------------------------------------

/**
 * Returns true when unitA and unitB belong to the same "measurement category":
 * - volume and weight: any unit of the same type qualifies
 * - count: unit names must match exactly because each count unit (whole, pinch,
 *   dash, or a future custom name) represents a semantically distinct category
 */
export function isSameMeasurementCategory(unitA: MeasurementUnit, unitB: MeasurementUnit): boolean {
  const typeA = unitType(unitA);
  const typeB = unitType(unitB);
  if (typeA !== typeB) return false;
  if (typeA === "count") return unitA === unitB;
  return true;
}

/**
 * Returns the amount to use after an ingredient selection change.
 * Preserves the current amount when the new ingredient is a direct child of
 * the old ingredient and shares the same measurement category; otherwise
 * resets to the new ingredient's default measurement value.
 */
export function resolveAmountOnIngredientChange(
  oldIngredientId: IngredientId | undefined,
  newIngredientId: IngredientId,
  currentAmount: ReadonlyDeep<Measurement> | undefined,
  allIngredients: ReadonlyDeep<Ingredient[]>,
): Measurement {
  const newIngredient = getByIdOrThrow(Ingredient, allIngredients, newIngredientId);
  if (
    currentAmount &&
    oldIngredientId &&
    newIngredient.parent_id === oldIngredientId &&
    isSameMeasurementCategory(currentAmount.unit, newIngredient.default_measurement_value.unit)
  ) {
    return currentAmount;
  }

  return newIngredient.default_measurement_value;
}

// ---------------------------------------------------------------------------
// Shared prop interfaces
// ---------------------------------------------------------------------------

type RecipeSectionItemRowProps<T extends SectionItem = SectionItem> = ReadonlyDeep<{
  item: T;
  onChange: (item: ReadonlyDeep<T>) => void;
  onRemove: () => void;
}>;

type WithIngredientsProps = ReadonlyDeep<{
  allIngredients: Ingredient[];
  allLabels: KitchenwareLabel[];
}>;

/**
 * Skipped-item decoration (session summary): items in `skippedIds` render with
 * the danger background and a floating "skipped" label, and offer Restore /
 * Dismiss actions instead of remove.
 */
type WithSkippedItemsProps = ReadonlyDeep<{
  skippedIds?: ReadonlySet<SectionItemId> | undefined;
  onRestoreItem?: ((id: SectionItemId) => void) | undefined;
  onDismissItem?: ((id: SectionItemId) => void) | undefined;
}>;

type SkippedRowProps = ReadonlyDeep<{
  skipped?: boolean | undefined;
  onRestore?: (() => void) | undefined;
  onDismiss?: (() => void) | undefined;
}>;

/**
 * Rows that hold a draft need to know whether they were added during this
 * editing session: a row that has never been committed has no previous state to
 * revert to, so cancelling it removes the row instead.
 */
type NewRowProps = ReadonlyDeep<{
  isNew?: boolean | undefined;
}>;

type SkippedRowActionsProps = SkippedRowProps &
  ReadonlyDeep<{
    /** Human-readable name used in the Restore/Dismiss accessible labels. */
    itemName: string;
  }>;

function SkippedRowActions({ itemName, onRestore, onDismiss }: SkippedRowActionsProps) {
  return (
    <>
      <span className="recipe-editor-item-skipped-label">skipped</span>
      <button
        type="button"
        className="recipe-editor-item-restore"
        onClick={onRestore}
        aria-label={`Restore ${itemName}`}
      >
        Restore
      </button>
      <button
        type="button"
        className="recipe-editor-item-dismiss"
        onClick={onDismiss}
        aria-label={`Dismiss ${itemName}`}
      >
        ✕
      </button>
    </>
  );
}

// ---------------------------------------------------------------------------
// IngredientItemRow
// ---------------------------------------------------------------------------

type IngredientItemRowProps = RecipeSectionItemRowProps<IngredientItem> &
  WithIngredientsProps &
  SkippedRowProps;

/**
 * An ingredient row writes its edits through immediately — the name and amount
 * update as they are picked — so its "↩" restores the item as it was when the
 * editor opened rather than reverting a draft. Nothing is held back from the
 * section tree, so the row needs no entry in the pending-edits registry.
 */
function IngredientItemRow({
  item,
  allIngredients,
  allLabels,
  onChange,
  onRemove,
  skipped,
  onRestore,
  onDismiss,
}: IngredientItemRowProps) {
  const [isEditingIngredient, setIsEditingIngredient] = useState(false);
  const itemAtOpenRef = useRef(item);
  // The kitchenware store loads asynchronously; fall back to the raw id until
  // the ingredient arrives rather than crashing the editor.
  const ingredient = allIngredients.find((i) => i.id === item.ingredient_id);
  const ingredientName = ingredient?.name ?? item.ingredient_id;
  const amount = item.customAmount ?? ingredient?.default_measurement_value;

  function openEditor() {
    itemAtOpenRef.current = item;
    setIsEditingIngredient(true);
  }

  function handleIngredientChange(id: IngredientId | undefined) {
    if (id) {
      const newAmount = resolveAmountOnIngredientChange(
        item.ingredient_id,
        id,
        item.customAmount,
        allIngredients,
      );
      onChange({ ...item, ingredient_id: id, customAmount: newAmount });
    }
  }

  function handleAccept() {
    setIsEditingIngredient(false);
  }

  function handleCancel() {
    onChange(revertIngredientItem(itemAtOpenRef.current, item));
    setIsEditingIngredient(false);
  }

  return (
    <div
      className={`recipe-editor-item recipe-editor-item--ingredients${skipped === true ? " recipe-editor-item--skipped" : ""}`}
      role="group"
      aria-label={`Ingredient: ${ingredientName}`}
    >
      {isEditingIngredient ? (
        <AcceptOrCancelEditor
          cancelLabel="Cancel changes to ingredient"
          acceptLabel="Accept changes to ingredient"
          onCancel={handleCancel}
          onAccept={handleAccept}
          autoFocus
        >
          <IngredientSelector
            value={item.ingredient_id}
            options={allIngredients}
            labels={allLabels}
            onChange={handleIngredientChange}
            ariaLabel={`Change ingredient (currently ${ingredientName})`}
          />
          {amount !== undefined && (
            <MeasurementEditor
              value={amount}
              onCommit={(newAmount) => onChange({ ...item, customAmount: newAmount })}
            />
          )}
          <EditActions />
        </AcceptOrCancelEditor>
      ) : (
        <>
          <EditButton label={`Edit ingredient: ${ingredientName}`} onClick={openEditor} />
          <span className="recipe-editor-item-label">{ingredientName}</span>
          {amount !== undefined && (
            <span className="recipe-editor-item-amount">
              {formatAmount(amount.value, amount.unit)}
            </span>
          )}
        </>
      )}
      {skipped === true ? (
        <SkippedRowActions itemName={ingredientName} onRestore={onRestore} onDismiss={onDismiss} />
      ) : (
        <RemoveButton label={`Remove ingredient ${ingredientName}`} onClick={onRemove} />
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// NewIngredientRow — draft for adding a new ingredient with required amount
// ---------------------------------------------------------------------------

type NewIngredientRowProps = WithIngredientsProps &
  ReadonlyDeep<{
    onAdd: (item: ReadonlyDeep<IngredientItem>) => void;
    onCancel: () => void;
  }>;

function NewIngredientRow({ allIngredients, allLabels, onAdd, onCancel }: NewIngredientRowProps) {
  const [ingredient_id, setIngredientId] = useState<IngredientId | undefined>(undefined);
  const [amount, setAmount] = useState<Measurement | undefined>(undefined);

  const selectedIngredient =
    ingredient_id !== undefined ? allIngredients.find((i) => i.id === ingredient_id) : undefined;
  const selectedIngredientAmount = amount ?? selectedIngredient?.default_measurement_value;

  function handleSelectIngredient(id: IngredientId | undefined) {
    if (id !== undefined) {
      setAmount(resolveAmountOnIngredientChange(ingredient_id, id, amount, allIngredients));
    }
    setIngredientId(id);
  }

  function handleAdd() {
    if (!selectedIngredient) return;
    onAdd({
      kind: "ingredient",
      id: randomId(SectionItemId),
      ingredient_id: selectedIngredient.id,
      ...(amount ? { customAmount: amount } : {}),
    });
  }

  return (
    <div
      className="recipe-editor-item recipe-editor-item--new-ingredient"
      role="group"
      aria-label="New ingredient"
    >
      {/* Named "Add"/"Cancel" rather than "✔︎"/"↩" — this row adds an item
          instead of committing edits to one — but it answers Enter and Escape
          like every other editor. */}
      <AcceptOrCancelEditor
        cancelLabel="Cancel adding ingredient"
        acceptLabel="Confirm add ingredient"
        onCancel={onCancel}
        onAccept={handleAdd}
        autoFocus
      >
        <IngredientSelector
          value={ingredient_id}
          options={allIngredients}
          labels={allLabels}
          onChange={handleSelectIngredient}
          ariaLabel="Select new ingredient"
          placeholder="— Choose ingredient —"
        />
        {selectedIngredientAmount && (
          <MeasurementEditor value={selectedIngredientAmount} onCommit={setAmount} />
        )}
        <div className="recipe-editor-new-ingredient-actions">
          <button
            type="button"
            className="recipe-editor-new-ingredient-add"
            onClick={handleAdd}
            disabled={ingredient_id === undefined}
            aria-label={
              selectedIngredient !== undefined
                ? `Add ${selectedIngredient.name} to section`
                : "Confirm add ingredient"
            }
          >
            Add
          </button>
          <button
            type="button"
            className="recipe-editor-new-ingredient-cancel"
            onClick={onCancel}
            aria-label="Cancel adding ingredient"
          >
            Cancel
          </button>
        </div>
      </AcceptOrCancelEditor>
    </div>
  );
}

// ---------------------------------------------------------------------------
// ContainerItemRow
// ---------------------------------------------------------------------------

type ContainerItemRowProps = RecipeSectionItemRowProps<ContainerItem> &
  WithIngredientsProps &
  WithSkippedItemsProps &
  NewRowProps;

/**
 * A container row toggles between a one-line summary and an inline editor for
 * its header fields (type, descriptor, ordered), which are committed with "✔︎"
 * and reverted with "↩" — the same draft flow as InstructionRow. Its nested
 * ingredient rows stay visible and write through immediately, since each one
 * confirms its own edits.
 */
function ContainerItemRow({
  item,
  isNew = false,
  allIngredients,
  allLabels,
  onChange,
  onRemove,
  skippedIds,
  onRestoreItem,
  onDismissItem,
}: ContainerItemRowProps) {
  const uid = useId();
  const [showingNewIngredient, setShowingNewIngredient] = useState(false);
  // A row added in this editing session opens straight into its editor. Keyed
  // off `isNew` rather than off the item being blank, so a row that was
  // accepted while still blank collapses to its summary like any other.
  const [editing, setEditing] = useState(isNew);
  const [draft, setDraft] = useState(item);
  const [accepted, setAccepted] = useState(false);
  // The name is optional: it stays hidden behind a "+ Name" button until the
  // container has one or the user asks for it. Asking for it also focuses the
  // input, which only exists after the render that reveals it — hence the
  // request flag consumed by an effect rather than a focus call here.
  const [showNameInput, setShowNameInput] = useState(() => item.descriptor !== "");
  const [focusNameRequested, setFocusNameRequested] = useState(false);
  const nameInputRef = useRef<HTMLInputElement>(null);
  const snapshotAtOpenRef = useRef(item);
  const containerName = containerDisplayName(item);
  const containerDetails = containerSummaryDetails(item);

  // A row added in this editing session has nothing to revert to until it has
  // been accepted once, so cancelling it drops the row instead.
  const discardRemovesItem = isNew && !accepted;
  const pending = editing && (discardRemovesItem || !isEqual(draft, snapshotAtOpenRef.current));

  function closeEditor() {
    setAccepted(true);
    setEditing(false);
  }

  function revertEditor() {
    setDraft(item);
    setShowNameInput(item.descriptor !== "");
    setEditing(false);
  }

  usePendingEdit(item.id, pending, {
    buildAccepted: () => mergeContainerDraft(snapshotAtOpenRef.current, draft, item),
    discardRemovesItem,
    revert: revertEditor,
    close: closeEditor,
  });

  function openEditor() {
    snapshotAtOpenRef.current = item;
    setDraft(item);
    setShowNameInput(item.descriptor !== "");
    setEditing(true);
  }

  // Runs in the commit that mounts the input, so the focus lands on a live
  // element (and never on a row that was cancelled in the meantime).
  useEffect(() => {
    if (!focusNameRequested) return;
    nameInputRef.current?.focus();
    setFocusNameRequested(false);
  }, [focusNameRequested]);

  function handleAddName() {
    setShowNameInput(true);
    setFocusNameRequested(true);
  }

  function handleAccept() {
    onChange(mergeContainerDraft(snapshotAtOpenRef.current, draft, item));
    closeEditor();
  }

  function handleCancel() {
    if (discardRemovesItem) {
      onRemove();
      return;
    }
    revertEditor();
  }

  return (
    <div
      className={`recipe-editor-item recipe-editor-item--container${discardRemovesItem ? " recipe-editor-item--new" : ""}`}
      role="group"
      aria-label={`Container: ${containerName} — ${item.descriptor}`}
    >
      {editing ? (
        <AcceptOrCancelEditor
          cancelLabel={discardRemovesItem ? "Discard new container" : "Cancel changes to container"}
          acceptLabel="Accept changes to container"
          onCancel={handleCancel}
          onAccept={handleAccept}
          autoFocus
        >
          {/* No aria-labels: the wrapping <label>s are the accessible names, so
              they cannot drift from the visible text. */}
          <div className="recipe-editor-container-fields">
            <label className="recipe-editor-container-field">
              <span className="recipe-editor-container-field-label">Type</span>
              <select
                id={`${uid}-container`}
                className="recipe-editor-container-select"
                value={draft.container_id}
                onChange={(e) =>
                  setDraft({ ...draft, container_id: loadId(ContainerId, e.target.value) })
                }
              >
                {COMMON_CONTAINERS.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
            </label>
            {showNameInput ? (
              <label className="recipe-editor-container-field">
                <span className="recipe-editor-container-field-label">Name</span>
                <input
                  ref={nameInputRef}
                  id={`${uid}-descriptor`}
                  className="recipe-editor-container-descriptor"
                  value={draft.descriptor}
                  onChange={(e) => setDraft({ ...draft, descriptor: e.target.value })}
                />
              </label>
            ) : (
              <button
                type="button"
                className="recipe-editor-container-add-name-btn"
                onClick={handleAddName}
                aria-label="Add container name"
              >
                + Name
              </button>
            )}
            <EditActions />
          </div>
          <div className="recipe-editor-container-ordered-row">
            <label className="recipe-editor-container-ordered">
              <input
                type="checkbox"
                checked={draft.ordered ?? false}
                onChange={(e) => setDraft({ ...draft, ordered: e.target.checked })}
                id={`${uid}-ordered`}
                aria-label="Ordered list"
              />
              ordered
            </label>
            <InfoTip
              label="What does ordered mean?"
              text="Annotates that the ingredients should be added in the specified order"
            />
          </div>
        </AcceptOrCancelEditor>
      ) : (
        <div className="recipe-editor-item-header">
          <EditButton label={`Edit container: ${containerName}`} onClick={openEditor} />
          <span className="recipe-editor-container-summary">
            <strong className="recipe-editor-container-summary-name">{containerName}</strong>
            {containerDetails !== "" && (
              <span className="recipe-editor-container-summary-details"> {containerDetails}</span>
            )}
          </span>
        </div>
      )}
      {/* After the header (so it follows the header's "✎" for a keyboard) but
          before the nested ingredient rows, which have their own actions. */}
      <RemoveButton label={`Remove container ${containerName}`} onClick={onRemove} />
      <div className="recipe-editor-container-contents">
        {item.contents.map((content, i) => (
          <IngredientItemRow
            key={content.id}
            item={content}
            allIngredients={allIngredients}
            allLabels={allLabels}
            skipped={skippedIds?.has(content.id) === true}
            onRestore={() => onRestoreItem?.(content.id)}
            onDismiss={() => onDismissItem?.(content.id)}
            onChange={(updated) => {
              const newContents = item.contents.map((c, j) => (j === i ? updated : c));
              onChange({ ...item, contents: newContents });
            }}
            onRemove={() =>
              onChange({ ...item, contents: item.contents.filter((_, j) => j !== i) })
            }
          />
        ))}
        {showingNewIngredient ? (
          <NewIngredientRow
            allIngredients={allIngredients}
            allLabels={allLabels}
            onAdd={(newItem) => {
              onChange({ ...item, contents: [...item.contents, newItem] });
              setShowingNewIngredient(false);
            }}
            onCancel={() => setShowingNewIngredient(false)}
          />
        ) : (
          <button
            type="button"
            className="recipe-editor-container-add-ingredient-btn"
            onClick={() => setShowingNewIngredient(true)}
            aria-label={`Add ingredient to ${containerName}`}
          >
            + Add ingredient
          </button>
        )}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// InstructionRow
// ---------------------------------------------------------------------------

type InstructionRowProps = RecipeSectionItemRowProps<Instruction> &
  SkippedRowProps &
  NewRowProps & {
    readonly allIngredients: ReadonlyDeep<Ingredient[]>;
    readonly instructionIngredientNodes: TreeNode[];
  };

function InstructionRow({
  item,
  isNew = false,
  allIngredients,
  instructionIngredientNodes,
  onChange,
  onRemove,
  skipped,
  onRestore,
  onDismiss,
}: InstructionRowProps) {
  const uid = useId();
  // A row added in this editing session opens straight into its editor. Keyed
  // off `isNew` rather than off the item being blank, so a row that was
  // accepted while still blank collapses to its summary like any other.
  const [editing, setEditing] = useState(isNew);
  const [draft, setDraft] = useState(item);
  const [accepted, setAccepted] = useState(false);
  const snapshotAtOpenRef = useRef(item);

  // A row added in this editing session has nothing to revert to until it has
  // been accepted once, so cancelling it drops the row instead.
  const discardRemovesItem = isNew && !accepted;
  const pending = editing && (discardRemovesItem || !isEqual(draft, snapshotAtOpenRef.current));

  function closeEditor() {
    setAccepted(true);
    setEditing(false);
  }

  function revertEditor() {
    setDraft(item);
    setEditing(false);
  }

  usePendingEdit(item.id, pending, {
    buildAccepted: () => mergeInstructionDraft(snapshotAtOpenRef.current, draft, item),
    discardRemovesItem,
    revert: revertEditor,
    close: closeEditor,
  });

  function openEditor() {
    snapshotAtOpenRef.current = item;
    setDraft(item);
    setEditing(true);
  }

  function handleAccept() {
    onChange(mergeInstructionDraft(snapshotAtOpenRef.current, draft, item));
    closeEditor();
  }

  function handleCancel() {
    if (discardRemovesItem) {
      onRemove();
      return;
    }
    revertEditor();
  }

  function handleIngredientsChange(ids: readonly IngredientId[]) {
    if (ids.length > 0) {
      setDraft({ ...draft, ingredient_ids: ids });
    } else {
      const { ingredient_ids: _, ...rest } = draft;
      setDraft(rest);
    }
  }

  const instructionName = item.instruction || "instruction";
  const instructionDetails = instructionSummaryDetails(item, allIngredients);

  function removeControl() {
    return skipped === true ? (
      <SkippedRowActions itemName={instructionName} onRestore={onRestore} onDismiss={onDismiss} />
    ) : (
      <RemoveButton label="Remove instruction" onClick={onRemove} />
    );
  }

  const rowClassName = [
    "recipe-editor-item recipe-editor-item--instruction",
    skipped === true ? " recipe-editor-item--skipped" : "",
    discardRemovesItem ? " recipe-editor-item--new" : "",
  ].join("");

  if (!editing) {
    return (
      <div
        className={rowClassName}
        role="group"
        aria-label={`Instruction: ${item.instruction || "new"}`}
      >
        <EditButton label={`Edit instruction: ${instructionName}`} onClick={openEditor} />
        <span className="recipe-editor-instruction-summary">
          <strong className="recipe-editor-instruction-summary-name">
            {instructionSummaryName(item)}
          </strong>
          {instructionDetails !== "" && (
            <span className="recipe-editor-instruction-summary-details"> {instructionDetails}</span>
          )}
          {item.description !== undefined && (
            <span className="recipe-editor-instruction-summary-description">
              {item.description}
            </span>
          )}
        </span>
        {/* After the summary it removes, matching the container row: the
            floated "✕" reads last rather than interrupting the row's text. */}
        {removeControl()}
      </div>
    );
  }

  return (
    <div
      className={rowClassName}
      role="group"
      aria-label={`Instruction: ${item.instruction || "new"}`}
    >
      {removeControl()}

      <AcceptOrCancelEditor
        cancelLabel={
          discardRemovesItem ? "Discard new instruction" : "Cancel changes to instruction"
        }
        acceptLabel="Accept changes to instruction"
        onCancel={handleCancel}
        onAccept={handleAccept}
        autoFocus
      >
        <div className="recipe-editor-item-header">
          {/* No aria-label: the wrapping <label> is the accessible name, so it
            cannot drift from the visible text. */}
          <label className="recipe-editor-instruction-action-label">
            Action
            <input
              id={`${uid}-instruction`}
              className="recipe-editor-instruction-text"
              value={draft.instruction}
              onChange={(e) => setDraft({ ...draft, instruction: e.target.value })}
            />
          </label>
        </div>

        <label className="recipe-editor-instruction-description-label">
          Description
          {/* Enter inserts a newline, as in the text block editor. */}
          <textarea
            id={`${uid}-description`}
            className="recipe-editor-instruction-description"
            value={draft.description ?? ""}
            rows={2}
            onChange={(e) => {
              if (e.target.value !== "") {
                setDraft({ ...draft, description: e.target.value });
              } else {
                const { description: _, ...rest } = draft;
                setDraft(rest);
              }
            }}
          />
        </label>

        <label className="recipe-editor-instruction-equipment-label">
          Equipment
          <select
            id={`${uid}-equipment`}
            className="recipe-editor-instruction-equipment"
            value={draft.equipment_id ?? ""}
            onChange={(e) => {
              if (e.target.value) {
                setDraft({ ...draft, equipment_id: loadId(EquipmentId, e.target.value) });
              } else {
                const { equipment_id: _, ...rest } = draft;
                setDraft(rest);
              }
            }}
            aria-label="Equipment"
          >
            <option value="">— No equipment —</option>
            {COMMON_EQUIPMENT.map((eq) => (
              <option key={eq.id} value={eq.id}>
                {eq.name}
              </option>
            ))}
          </select>
        </label>

        <div className="recipe-editor-instruction-duration">
          <label className="recipe-editor-instruction-duration-label">
            Duration:
            {draft.duration_seconds !== undefined ? (
              <DurationEditor
                value={draft.duration_seconds}
                onCommit={(s) => setDraft({ ...draft, duration_seconds: s })}
              />
            ) : (
              <button
                type="button"
                className="recipe-editor-instruction-add-duration"
                onClick={() => setDraft({ ...draft, duration_seconds: 300 })}
              >
                + Add duration
              </button>
            )}
          </label>
          {draft.duration_seconds !== undefined && (
            <button
              type="button"
              className="recipe-editor-instruction-remove-duration"
              onClick={() => {
                const { duration_seconds: _, ...rest } = draft;
                setDraft(rest);
              }}
              aria-label="Remove duration"
            >
              ✕
            </button>
          )}
        </div>

        <div className="recipe-editor-instruction-ingredients">
          <span className="recipe-editor-instruction-ing-label">Ingredients:</span>
          <InstructionIngredientSelector
            nodes={instructionIngredientNodes}
            selectedIds={draft.ingredient_ids ?? []}
            onChange={handleIngredientsChange}
          />
        </div>

        <EditActions />
      </AcceptOrCancelEditor>
    </div>
  );
}

// ---------------------------------------------------------------------------
// TextBlockRow
// ---------------------------------------------------------------------------

type TextBlockRowProps = RecipeSectionItemRowProps<TextBlock> & NewRowProps;

/**
 * Like the instruction and container rows, a text block holds its edits in a
 * local `draft` until "✔︎", so the dashed border on an unaccepted row means
 * what it says: nothing has reached the section tree yet. "↩" reverts, or
 * removes the row when it was added during this editing session and never
 * accepted.
 */
function TextBlockRow({ item, isNew = false, onChange, onRemove }: TextBlockRowProps) {
  const uid = useId();
  // A row added in this editing session opens straight into its editor. Keyed
  // off `isNew` rather than off the text being empty, so a block that was
  // accepted while still empty collapses to its summary like any other.
  const [editing, setEditing] = useState(isNew);
  const [draft, setDraft] = useState(item);
  const [accepted, setAccepted] = useState(false);
  const snapshotAtOpenRef = useRef(item);

  const discardRemovesItem = isNew && !accepted;
  const pending = editing && (discardRemovesItem || !isEqual(draft, snapshotAtOpenRef.current));

  function closeEditor() {
    setAccepted(true);
    setEditing(false);
  }

  function revertEditor() {
    setDraft(item);
    setEditing(false);
  }

  usePendingEdit(item.id, pending, {
    buildAccepted: () => mergeTextBlockDraft(snapshotAtOpenRef.current, draft, item),
    discardRemovesItem,
    revert: revertEditor,
    close: closeEditor,
  });

  function openEditor() {
    snapshotAtOpenRef.current = item;
    setDraft(item);
    setEditing(true);
  }

  function handleAccept() {
    onChange(mergeTextBlockDraft(snapshotAtOpenRef.current, draft, item));
    closeEditor();
  }

  function handleCancel() {
    if (discardRemovesItem) {
      onRemove();
      return;
    }
    revertEditor();
  }

  return (
    <div
      className={`recipe-editor-item recipe-editor-item--text-block${discardRemovesItem ? " recipe-editor-item--new" : ""}`}
      role="group"
      aria-label="Text block"
    >
      {editing ? (
        <AcceptOrCancelEditor
          cancelLabel={discardRemovesItem ? "Discard new text block" : "Cancel changes to text"}
          acceptLabel="Accept changes to text"
          onCancel={handleCancel}
          onAccept={handleAccept}
          autoFocus
        >
          {/* Enter inserts a newline here rather than accepting the row — the
              AcceptOrCancelEditor leaves a <textarea> its own Enter key. */}
          <textarea
            className="recipe-editor-text-block-input"
            value={draft.text}
            onChange={(e) => setDraft({ ...draft, text: e.target.value })}
            id={`${uid}-text`}
            aria-label="Text block content"
            rows={3}
          />
          <EditActions />
          <RemoveButton label="Remove text block" onClick={onRemove} />
        </AcceptOrCancelEditor>
      ) : (
        <>
          <EditButton label="Edit text block" onClick={openEditor} />
          <p className="recipe-editor-text-block-summary">{item.text || "Untitled text block"}</p>
          <RemoveButton label="Remove text block" onClick={onRemove} />
        </>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// SectionEditor (recursive)
// ---------------------------------------------------------------------------

type NewItemKind = "ingredient" | "container" | "instruction" | "text_block" | "section";

type SectionEditorProps = RecipeSectionItemRowProps<Section> &
  WithIngredientsProps &
  WithSkippedItemsProps & {
    readonly depth: number;
    readonly instructionIngredientNodes: TreeNode[];
  };

function SectionEditor({
  item: section,
  depth,
  allIngredients,
  allLabels,
  instructionIngredientNodes,
  onChange,
  onRemove,
  skippedIds,
  onRestoreItem,
  onDismissItem,
}: SectionEditorProps) {
  const uid = useId();
  const [showingNewIngredient, setShowingNewIngredient] = useState(false);
  // The header collapses to its text (or to a "+ Add Section Header" button
  // when unset) and opens into an inline editor. Header edits write through
  // immediately, so "↩" restores the header the section had when the editor
  // opened rather than reverting a draft.
  const [editingHeader, setEditingHeader] = useState(false);
  const headerAtOpenRef = useRef(section.header);
  // Rows added here (rather than loaded from the recipe) have no committed
  // state, so cancelling their first edit removes them. Stored in a ref because
  // adding a row already re-renders through `onChange`.
  const addedItemIdsRef = useRef(new Set<SectionItemId>());
  const Heading = headingForDepth(depth);

  function setHeader(header: string | undefined) {
    if (header !== undefined && header !== "") {
      onChange({ ...section, header });
    } else {
      const { header: _, ...rest } = section;
      onChange(rest);
    }
  }

  function openHeaderEditor() {
    headerAtOpenRef.current = section.header;
    setEditingHeader(true);
  }

  function handleCancelHeader() {
    setHeader(headerAtOpenRef.current);
    setEditingHeader(false);
  }

  function updateItem(index: number, updated: ReadonlyDeep<SectionItem>) {
    const newContents = section.contents.map((item, i) => (i === index ? updated : item));
    onChange({ ...section, contents: newContents });
  }

  function removeItem(index: number) {
    onChange({ ...section, contents: section.contents.filter((_, i) => i !== index) });
  }

  function addItem(kind: NewItemKind) {
    if (kind === "ingredient") {
      setShowingNewIngredient(true);
      return;
    }
    const newId = randomId(SectionItemId);
    let newItem: SectionItem;
    if (kind === "container") {
      newItem = {
        kind: "container",
        id: newId,
        container_id: COMMON_CONTAINERS[0].id,
        descriptor: "",
        contents: [],
      };
    } else if (kind === "instruction") {
      newItem = { kind: "instruction", id: newId, instruction: "" };
    } else if (kind === "text_block") {
      newItem = { kind: "text_block", id: newId, text: "" };
    } else {
      if (depth >= 5) return;
      newItem = { kind: "section", id: newId, contents: [] };
    }
    addedItemIdsRef.current.add(newId);
    onChange({ ...section, contents: [...section.contents, newItem] });
  }

  return (
    <div
      role="group"
      className={`recipe-editor-section recipe-editor-section--depth-${depth}`}
      aria-label={`Section: ${section.header ?? "unnamed"}`}
    >
      <div className="recipe-editor-section-header-row">
        {editingHeader ? (
          <AcceptOrCancelEditor
            cancelLabel="Cancel changes to section header"
            acceptLabel="Accept changes to section header"
            onCancel={handleCancelHeader}
            onAccept={() => setEditingHeader(false)}
            autoFocus
          >
            <Heading className="recipe-editor-section-heading">
              <input
                className="recipe-editor-section-header-input"
                value={section.header ?? ""}
                onChange={(e) => setHeader(e.target.value)}
                id={`${uid}-header`}
                aria-label="Section header"
              />
            </Heading>
            <EditActions />
          </AcceptOrCancelEditor>
        ) : section.header !== undefined ? (
          <>
            <EditButton
              label={`Edit section header: ${section.header}`}
              onClick={openHeaderEditor}
            />
            <Heading className="recipe-editor-section-heading">{section.header}</Heading>
          </>
        ) : (
          <button
            type="button"
            className="recipe-editor-add-section-header-btn"
            onClick={openHeaderEditor}
            aria-label="Add section header"
          >
            + Add Section Header
          </button>
        )}
        <RemoveButton label="Remove section" onClick={onRemove} />
      </div>

      <div className="recipe-editor-section-contents">
        {section.contents.map((item, i) => {
          if (item.kind === "ingredient") {
            return (
              <IngredientItemRow
                key={item.id}
                item={item}
                allIngredients={allIngredients}
                allLabels={allLabels}
                skipped={skippedIds?.has(item.id) === true}
                onRestore={() => onRestoreItem?.(item.id)}
                onDismiss={() => onDismissItem?.(item.id)}
                onChange={(updated) => updateItem(i, updated)}
                onRemove={() => removeItem(i)}
              />
            );
          }
          if (item.kind === "container") {
            return (
              <ContainerItemRow
                key={item.id}
                item={item}
                isNew={addedItemIdsRef.current.has(item.id)}
                allIngredients={allIngredients}
                allLabels={allLabels}
                skippedIds={skippedIds}
                onRestoreItem={onRestoreItem}
                onDismissItem={onDismissItem}
                onChange={(updated) => updateItem(i, updated)}
                onRemove={() => removeItem(i)}
              />
            );
          }
          if (item.kind === "instruction") {
            return (
              <InstructionRow
                key={item.id}
                item={item}
                isNew={addedItemIdsRef.current.has(item.id)}
                allIngredients={allIngredients}
                instructionIngredientNodes={instructionIngredientNodes}
                skipped={skippedIds?.has(item.id) === true}
                onRestore={() => onRestoreItem?.(item.id)}
                onDismiss={() => onDismissItem?.(item.id)}
                onChange={(updated) => updateItem(i, updated)}
                onRemove={() => removeItem(i)}
              />
            );
          }
          if (item.kind === "text_block") {
            return (
              <TextBlockRow
                key={item.id}
                item={item}
                isNew={addedItemIdsRef.current.has(item.id)}
                onChange={(updated) => updateItem(i, updated)}
                onRemove={() => removeItem(i)}
              />
            );
          }
          if (item.kind === "section" && depth < 5) {
            return (
              <SectionEditor
                key={item.id}
                item={item}
                depth={depth + 1}
                allIngredients={allIngredients}
                allLabels={allLabels}
                instructionIngredientNodes={instructionIngredientNodes}
                skippedIds={skippedIds}
                onRestoreItem={onRestoreItem}
                onDismissItem={onDismissItem}
                onChange={(updated) => updateItem(i, updated)}
                onRemove={() => removeItem(i)}
              />
            );
          }
          return null;
        })}
        {showingNewIngredient && (
          <NewIngredientRow
            allIngredients={allIngredients}
            allLabels={allLabels}
            onAdd={(newItem) => {
              onChange({ ...section, contents: [...section.contents, newItem] });
              setShowingNewIngredient(false);
            }}
            onCancel={() => setShowingNewIngredient(false)}
          />
        )}
      </div>

      <div className="recipe-editor-section-add-row">
        <span className="recipe-editor-section-add-label">Add:</span>
        <button
          type="button"
          onClick={() => addItem("ingredient")}
          aria-label="Add ingredient to section"
        >
          Ingredient
        </button>
        <button
          type="button"
          onClick={() => addItem("container")}
          aria-label="Add container to section"
        >
          Container
        </button>
        <button
          type="button"
          onClick={() => addItem("instruction")}
          aria-label="Add instruction to section"
        >
          Instruction
        </button>
        <button
          type="button"
          onClick={() => addItem("text_block")}
          aria-label="Add text block to section"
        >
          Text
        </button>
        {depth < 5 && (
          <button type="button" onClick={() => addItem("section")} aria-label="Add sub-section">
            Sub-section
          </button>
        )}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// RecipeIngredientsDisplay — computed read-only list derived from sections
// ---------------------------------------------------------------------------

type RecipeIngredientsDisplayProps = ReadonlyDeep<{
  sections: Section[];
  allIngredients: Ingredient[];
}>;

function RecipeIngredientsDisplay({ sections, allIngredients }: RecipeIngredientsDisplayProps) {
  const totals = useMemo(
    () => computeIngredientTotals(sections, allIngredients),
    [sections, allIngredients],
  );

  return (
    <section className="recipe-editor-section-block" aria-label="Ingredients">
      <h2 className="recipe-editor-section-title">Ingredients</h2>
      {totals.length === 0 ? (
        <p className="recipe-editor-ing-empty">
          Add ingredients to sections to see them listed here.
        </p>
      ) : (
        <div className="recipe-editor-ing-list">
          {totals.map((total) => (
            <div
              key={total.ingredient_id}
              className="recipe-editor-ing-row"
              aria-label={`Ingredient: ${total.name}`}
            >
              <span className="recipe-editor-ing-name">{total.name}</span>
              <span className="recipe-editor-ing-amounts">
                {total.amounts.length > 0 ? (
                  total.amounts.map(({ unit, value }) => formatAmount(value, unit)).join(", ")
                ) : (
                  <em className="recipe-editor-ing-no-amount">no amount</em>
                )}
              </span>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}

// ---------------------------------------------------------------------------
// RecipeVersionEditor — computed ingredients + editable instruction sections
// ---------------------------------------------------------------------------

export type RecipeVersionEditorProps = WithSkippedItemsProps &
  ReadonlyDeep<{
    sections: Section[];
    onChange: (sections: ReadonlyDeep<Section[]>) => void;
  }> & {
    /**
     * Collects rows whose inline editor holds uncommitted changes, so the page
     * that owns the save button can resolve them before saving. Without one,
     * row drafts are untracked and a page-level save silently drops them.
     */
    readonly pendingEdits?: PendingSectionEdits | undefined;
  };

/**
 * The editable body of a RecipeVersion: the computed Ingredients display and
 * the Instructions section tree. Shared by the recipe editor page and the
 * session summary (where `skippedIds` decorates skipped items with Restore /
 * Dismiss actions; still-skipped items are excluded from the aggregate
 * ingredient totals since they will be removed on save).
 */
export function RecipeVersionEditor({
  sections,
  onChange,
  skippedIds,
  onRestoreItem,
  onDismissItem,
  pendingEdits,
}: RecipeVersionEditorProps) {
  const { ingredients } = useIngredientStore();
  const { labels } = useLabelStore();

  const instructionIngredientNodes = useMemo(
    () => buildInstructionIngredientTree(sections, ingredients),
    [sections, ingredients],
  );
  const displaySections = useMemo(
    () =>
      skippedIds !== undefined && skippedIds.size > 0
        ? removeSectionItemsById(sections, skippedIds)
        : sections,
    [sections, skippedIds],
  );

  return (
    <PendingSectionEditsContext.Provider value={pendingEdits ?? null}>
      {/* Computed ingredients list */}
      <RecipeIngredientsDisplay sections={displaySections} allIngredients={ingredients} />

      {/* Instruction sections */}
      <section className="recipe-editor-section-block" aria-label="Instructions">
        <h2 className="recipe-editor-section-title">Instructions</h2>
        {sections.map((sec, i) => (
          <SectionEditor
            key={sec.id}
            item={sec}
            depth={1}
            allIngredients={ingredients}
            allLabels={labels}
            instructionIngredientNodes={instructionIngredientNodes}
            skippedIds={skippedIds}
            onRestoreItem={onRestoreItem}
            onDismissItem={onDismissItem}
            onChange={(updated) => onChange(sections.map((s, j) => (j === i ? updated : s)))}
            onRemove={() => onChange(sections.filter((_, j) => j !== i))}
          />
        ))}
        <button
          type="button"
          className="recipe-editor-add-section-btn"
          onClick={() => {
            const newSection: Section = {
              kind: "section",
              id: randomId(SectionItemId),
              contents: [],
            };
            onChange([...sections, newSection]);
          }}
          aria-label="Add section"
        >
          + Add section
        </button>
      </section>
    </PendingSectionEditsContext.Provider>
  );
}

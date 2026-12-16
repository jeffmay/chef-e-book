import {
  IngredientId,
  loadId,
  unitType,
  validateAndPassthrough,
  type Ingredient,
  type KitchenwareLabel,
  type KitchenwareLabelId,
  type Measurement,
  type MeasurementType,
  type MeasurementUnit,
} from "@recipe-book/shared";
import type { type } from "arktype";
import { Column } from "primereact/column";
import type { TreeNode } from "primereact/treenode";
import {
  TreeTable,
  type TreeTableEvent,
  type TreeTableExpandedKeysType,
  type TreeTableFilterMeta,
  type TreeTableSelectionKeysType,
} from "primereact/treetable";
import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { AcceptOrCancelEditor } from "../accept_or_cancel_editor/AcceptOrCancelEditor.tsx";
import { Modal } from "../modal/Modal.tsx";
import { MeasurementEditor } from "../measurement/MeasurementEditor.tsx";
import { buildIngredientTree, IngredientRow, IngredientRows } from "./buildIngredientTree.ts";
import { IngredientSelector } from "./IngredientSelector.tsx";
import "./IngredientsTable.css";
import { LabelEditor } from "./LabelEditor.tsx";
import { MultiSelectFilter } from "./MultiSelectFilter.tsx";
import type { ReadonlyDeep } from "type-fest";

// ---------------------------------------------------------------------------
// External label filter
// ---------------------------------------------------------------------------

export type ExternalLabelFilter = ReadonlyDeep<{
  label_ids: readonly KitchenwareLabelId[];
  mode: "all" | "any";
}>;

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const MEASUREMENT_TYPES = [
  "count",
  "volume",
  "weight",
] as const satisfies readonly MeasurementType[];

const UNIT_LABELS = {
  tsp: "tsp",
  tbsp: "tbsp",
  fl_oz: "fl oz",
  cup: "cup",
  pint: "pint",
  quart: "quart",
  gallon: "gallon",
  ml: "ml",
  l: "L",
  oz: "oz",
  lb: "lb",
  g: "g",
  kg: "kg",
  whole: "whole",
  pinch: "pinch",
  dash: "dash",
} as const satisfies Record<MeasurementUnit, string>;

const DEFAULT_BULK_MEASUREMENT = {
  value: { numerator: 1, denominator: 1 },
  unit: "cup",
} as const satisfies Measurement;

function formatMeasurement(m: Measurement): string {
  const { numerator: n, denominator: d } = m.value;
  const val = d === 1 ? `${n}` : `${n}/${d}`;
  return `${val} ${UNIT_LABELS[m.unit]}`;
}

type PKey = type.brand<string, "pkey">;

function pkey(ingredientId: IngredientId, colId: string): PKey {
  return `${ingredientId}|${colId}` as PKey;
}

function parseLabels(raw: string): string[] {
  return raw
    .split(",")
    .map((l) => l.trim())
    .filter((l) => l !== "");
}

function toTreeNode(row: IngredientRow): TreeNode {
  return {
    key: row.id,
    data: row,
    children: row.subRows.length > 0 ? row.subRows.map(toTreeNode) : undefined,
  };
}

// Renders one full-height vertical line per level of nesting, drawn (via CSS)
// in a compact fixed-width column at the far left of the name cell. Replaces
// PrimeReact's per-level horizontal indentation at every viewport size to
// reclaim horizontal space. Roots render zero lines but still reserve the
// column so the checkbox stays aligned across rows.
function DepthLines({ depth }: ReadonlyDeep<{ depth: number }>) {
  return (
    <span className="ingredients-table-depth" aria-hidden="true">
      {Array.from({ length: depth }, (_, i) => (
        <span key={i} className="ingredients-table-depth-line" />
      ))}
    </span>
  );
}

// TreeTable column filterFunctions — invoked per node with the resolved
// field value and the active filter value. Returning true keeps the node;
// the table itself walks the tree (lenient mode) to keep matching parents.

function typeFilterFunction(value: Measurement, selected: readonly string[]): boolean {
  if (selected.length === 0) return true;
  return selected.includes(unitType(value.unit) ?? "volume");
}

function labelsFilterFunction(value: readonly string[], selected: readonly string[]): boolean {
  if (selected.length === 0) return true;
  return selected.some((l) => value.includes(l));
}

// Every filter input below is a custom `filterElement` that drives the
// `filters` prop through component state, so the table never raises a real
// filter event. This handler exists only so TreeTable honours `filters`.
function noopFilter(): void {}

function extractSelectedIds(keys: TreeTableSelectionKeysType): IngredientId[] {
  const ids: IngredientId[] = [];
  for (const [key, val] of Object.entries(keys)) {
    if (typeof val === "object" && val !== null && val.checked === true) {
      ids.push(loadId(IngredientId, key));
    }
  }
  return ids;
}

// Returns true if the node itself matches all active filters (not via child).
function nodeMatchesFilters(
  row: IngredientRow,
  nameFilter: string,
  typeFilter: readonly string[],
  labelFilter: readonly string[],
): boolean {
  if (nameFilter !== "" && !row.name.toLowerCase().includes(nameFilter.toLowerCase())) return false;
  if (typeFilter.length > 0 && !typeFilterFunction(row.default_measurement_value, typeFilter))
    return false;
  if (labelFilter.length > 0 && !labelsFilterFunction(row.labels, labelFilter)) return false;
  return true;
}

// Collects selection keys for all nodes visible under lenient filtering:
// a node is included if it or any descendant matches. Returns checked=true
// for directly-matching nodes, partialChecked=true for ancestor-only matches.
function collectVisibleKeys(
  nodes: IngredientRow[],
  nameFilter: string,
  typeFilter: readonly string[],
  labelFilter: readonly string[],
  result: TreeTableSelectionKeysType,
): boolean {
  let anyMatch = false;
  for (const row of nodes) {
    const selfMatch = nodeMatchesFilters(row, nameFilter, typeFilter, labelFilter);
    const childMatch = collectVisibleKeys(row.subRows, nameFilter, typeFilter, labelFilter, result);
    if (selfMatch || childMatch) {
      result[row.id] = { checked: selfMatch, partialChecked: !selfMatch && childMatch };
      anyMatch = true;
    }
  }
  return anyMatch;
}

// ---------------------------------------------------------------------------
// Props
// ---------------------------------------------------------------------------

export type IngredientsTableProps = ReadonlyDeep<{
  ingredients: readonly Ingredient[];
  labels: readonly KitchenwareLabel[];
  external_label_filter?: ExternalLabelFilter;
  /**
   * Why `name` cannot be used for this ingredient (e.g. another ingredient already has it), or
   * `undefined` if it can. While it returns a message, the rename shows it and is not committed.
   */
  nameError?: (id: IngredientId, name: string) => string | undefined;
  /** Ingredients that share a name with another; each is flagged so it can be renamed. */
  duplicateIds?: ReadonlySet<IngredientId>;
  /** When given, the bulk-action bar offers to export the selected ingredients. */
  onExport?: (ids: readonly IngredientId[]) => void;
  /** When given, the bulk-action bar offers to delete the selected ingredients, after a confirmation. */
  onDelete?: (ids: readonly IngredientId[]) => void;
  /**
   * Titles of the recipes that use any of these ingredients; the delete confirmation lists them,
   * because deleting leaves those recipes pointing at an ingredient that no longer exists.
   */
  recipesUsing?: (ids: readonly IngredientId[]) => readonly string[];
  onRename: (id: IngredientId, name: string) => void;
  onSetMeasurementValue: (id: IngredientId, value: Measurement) => void;
  onSetLabels: (id: IngredientId, label_names: readonly string[]) => void;
  onSetParent: (id: IngredientId, parent_id: IngredientId | undefined) => void;
  onAddLabels: (ids: readonly IngredientId[], label_names: readonly string[]) => void;
  onRemoveLabels: (ids: readonly IngredientId[], label_names: readonly string[]) => void;
  onBulkSetMeasurementValue: (ids: readonly IngredientId[], value: Measurement) => void;
  onBulkSetParent: (ids: readonly IngredientId[], parent_id: IngredientId | undefined) => void;
}>;

// ---------------------------------------------------------------------------
// Main component
// ---------------------------------------------------------------------------

export function IngredientsTable({
  ingredients,
  labels,
  external_label_filter,
  nameError,
  duplicateIds,
  onExport,
  onDelete,
  recipesUsing,
  onRename,
  onSetMeasurementValue,
  onSetLabels,
  onSetParent,
  onAddLabels,
  onRemoveLabels,
  onBulkSetMeasurementValue,
  onBulkSetParent,
}: IngredientsTableProps) {
  const [expandedKeys, setExpandedKeys] = useState<TreeTableExpandedKeysType>({});
  const [selectionKeys, setSelectionKeys] = useState<TreeTableSelectionKeysType>({});
  const [pendingEdits, setPendingEdits] = useState<ReadonlyMap<PKey, string>>(new Map());
  const [nameFilter, setNameFilter] = useState("");
  const [typeFilter, setTypeFilter] = useState<string[]>([]);
  const [labelFilter, setLabelFilter] = useState<string[]>([]);
  const [bulkAddLabels, setBulkAddLabels] = useState<readonly string[]>([]);
  const [bulkRemoveLabels, setBulkRemoveLabels] = useState<readonly string[]>([]);
  // The bulk add/remove label editors are folded up by default and expanded
  // via their "⌄" toggle, keeping the bulk bar compact.
  const [bulkAddExpanded, setBulkAddExpanded] = useState(false);
  const [bulkRemoveExpanded, setBulkRemoveExpanded] = useState(false);
  const [bulkMeasurement, setBulkMeasurement] = useState<Measurement | null>(null);
  const [bulkParentId, setBulkParentId] = useState("");
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);
  const deleteBtnRef = useRef<HTMLButtonElement>(null);
  const [editingMeasurementFor, setEditingMeasurementFor] = useState<IngredientId | null>(null);

  // Per-row timers used to debounce name-cell clicks so that a single click
  // (select) and a double-click (edit) are distinguishable.  Using a Map lets
  // rapid clicks on *different* rows each keep their own pending timer.
  const clickTimersRef = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map());
  useEffect(() => {
    const timers = clickTimersRef.current;
    return () => timers.forEach((t) => clearTimeout(t));
  }, []);

  // Labels made for recipes (`cuisine:chinese`) are not offered on ingredients.
  const allLabelNames = useMemo(() => labels.map((l) => l.name).sort(), [labels]);

  const filteredIngredients = useMemo(() => {
    if (!external_label_filter || external_label_filter.label_ids.length === 0) {
      return ingredients;
    }
    const { label_ids, mode } = external_label_filter;
    return ingredients.filter((i) => {
      if (mode === "all") return label_ids.every((id) => i.labels.has(id));
      return label_ids.some((id) => i.labels.has(id));
    });
  }, [ingredients, external_label_filter]);

  const treeNodes = useMemo(() => {
    const rows = buildIngredientTree(filteredIngredients, labels);
    return rows.map(toTreeNode);
  }, [filteredIngredients, labels]);

  // Nesting depth per row key (roots = 0), used to draw the mobile-view depth
  // lines in place of PrimeReact's horizontal indentation.
  const depthByKey = useMemo(() => {
    const map = new Map<string, number>();
    function walk(nodes: readonly TreeNode[], depth: number): void {
      for (const node of nodes) {
        map.set(String(node.key), depth);
        if (node.children !== undefined) walk(node.children, depth + 1);
      }
    }
    walk(treeNodes, 0);
    return map;
  }, [treeNodes]);

  // TreeTable consults `filters` only when an `onFilter` handler is present.
  // Each entry is keyed by the column's `field`; blank filters are omitted so
  // the table skips filtering entirely when nothing is active.
  const treeFilters = useMemo<TreeTableFilterMeta>(() => {
    const filters: TreeTableFilterMeta = {};
    if (nameFilter !== "") {
      filters["name"] = { value: nameFilter, matchMode: "contains" };
    }
    if (typeFilter.length > 0) {
      filters["default_measurement_value"] = { value: typeFilter, matchMode: "custom" };
    }
    if (labelFilter.length > 0) {
      filters["labels"] = { value: labelFilter, matchMode: "custom" };
    }
    return filters;
  }, [nameFilter, typeFilter, labelFilter]);

  const hasActiveFilter = nameFilter !== "" || typeFilter.length > 0 || labelFilter.length > 0;

  // Auto-expand every node while a filter is active so matched descendants
  // (which the table keeps via lenient mode) are actually visible.
  useEffect(() => {
    if (hasActiveFilter) {
      const allKeys: TreeTableExpandedKeysType = {};
      function collectKeys(nodes: TreeNode[]) {
        for (const n of nodes) {
          if (n.children && n.children.length > 0) {
            allKeys[String(n.key)] = true;
            collectKeys(n.children);
          }
        }
      }
      collectKeys(treeNodes);
      setExpandedKeys(allKeys);
    } else {
      setExpandedKeys({});
    }
  }, [hasActiveFilter, treeNodes]);

  // ---------------------------------------------------------------------------
  // Selection helpers
  // ---------------------------------------------------------------------------

  function toggleRowSelection(nodeKey: string): void {
    setSelectionKeys((prev) => {
      const next: TreeTableSelectionKeysType = { ...prev };
      const current = next[nodeKey];
      if (typeof current === "object" && current !== null && current.checked) {
        delete next[nodeKey];
      } else {
        next[nodeKey] = { checked: true, partialChecked: false };
      }
      return next;
    });
  }

  function handleRowClick(event: TreeTableEvent): void {
    const key = event.node?.key;
    if (key == null) {
      console.warn("Missing event.node.key property from row click event", event);
      return;
    }
    const target = event.originalEvent.target as HTMLElement;
    if (
      target.closest("input") !== null ||
      target.closest("button") !== null ||
      target.closest("[data-editable]") !== null ||
      target.closest("[data-editing]") !== null
    ) {
      return;
    }
    toggleRowSelection(String(key));
  }

  // ---------------------------------------------------------------------------
  // Edit handlers
  // ---------------------------------------------------------------------------

  function onBeginEdit(ingredientId: IngredientId, colId: string, initial: string): void {
    setPendingEdits((prev) => new Map(prev).set(pkey(ingredientId, colId), initial));
  }

  function onUpdateEdit(ingredientId: IngredientId, colId: string, value: string): void {
    const key = pkey(ingredientId, colId);
    setPendingEdits((prev) => {
      if (!prev.has(key)) return prev;
      return new Map(prev).set(key, value);
    });
  }

  function onCommitEdit(ingredientId: IngredientId, colId: string): void {
    const key = pkey(ingredientId, colId);
    const value = pendingEdits.get(key);
    if (value === undefined) return;

    if (colId === "name") {
      const trimmed = value.trim();
      // A name that is taken keeps the editor open, with its message showing, instead of renaming.
      if (trimmed !== "" && nameError?.(ingredientId, trimmed) !== undefined) return;
      if (trimmed !== "") onRename(ingredientId, trimmed);
    } else if (colId === "labels") {
      onSetLabels(ingredientId, parseLabels(value));
    } else if (colId === "parent_name") {
      onSetParent(ingredientId, value !== "" ? loadId(IngredientId, value) : undefined);
    }

    setPendingEdits((prev) => {
      const next = new Map(prev);
      next.delete(key);
      return next;
    });
  }

  function onCancelEdit(ingredientId: IngredientId, colId: string): void {
    setPendingEdits((prev) => {
      const next = new Map(prev);
      next.delete(pkey(ingredientId, colId));
      return next;
    });
  }

  // ---------------------------------------------------------------------------
  // Column body templates
  // ---------------------------------------------------------------------------
  // The name column uses single-click to select and double-click to edit to avoid
  // accidental renames. Other columns (measurement, labels, parent) retain single-click
  // edit because their specialized inline editors are harder to trigger accidentally.

  function nameBody(node: TreeNode) {
    const [row] = validateAndPassthrough(IngredientRow, node.data);
    const depth = depthByKey.get(row.id) ?? 0;
    const pending = pendingEdits.get(pkey(row.id, "name"));
    if (pending !== undefined) {
      const error = pending.trim() === "" ? undefined : nameError?.(row.id, pending.trim());
      const errorId = `ingredients-table-name-error-${row.id}`;
      return (
        <span className="ingredients-table-name-cell">
          <DepthLines depth={depth} />
          <AcceptOrCancelEditor
            cancelLabel="Cancel edit"
            acceptLabel="Confirm edit"
            onCancel={() => onCancelEdit(row.id, "name")}
            onAccept={() => onCommitEdit(row.id, "name")}
          >
            <span className="ingredients-table-editing" data-editing>
              <input
                type="text"
                value={pending}
                className={`ingredients-table-edit-input${error === undefined ? "" : " field-input--error"}`}
                autoFocus
                id={`ingredients-table-edit-name-${row.id}`}
                aria-label={`Edit name for ${row.name}`}
                aria-invalid={error !== undefined}
                aria-describedby={error === undefined ? undefined : errorId}
                onChange={(e) => onUpdateEdit(row.id, "name", e.target.value)}
              />
              <div className="ingredients-table-edit-buttons">
                <button
                  type="button"
                  className="ingredients-table-cancel-btn"
                  onClick={() => onCancelEdit(row.id, "name")}
                  aria-label="Cancel edit"
                >
                  ↩
                </button>
                <button
                  type="button"
                  className="ingredients-table-confirm-btn"
                  onClick={() => onCommitEdit(row.id, "name")}
                  aria-label="Confirm edit"
                >
                  ✔︎
                </button>
              </div>
              {error !== undefined && (
                <span id={errorId} className="field-error" role="alert">
                  {error}
                </span>
              )}
            </span>
          </AcceptOrCancelEditor>
        </span>
      );
    }
    return (
      <span className="ingredients-table-name-cell">
        <DepthLines depth={depth} />
        <span
          className="ingredients-table-editable"
          data-editable
          role="button"
          tabIndex={0}
          aria-label={`Edit name for ${row.name}`}
          onClick={(e) => {
            e.stopPropagation();
            // Delay the selection action so a rapid second click can cancel it.
            // A dblclick fires two click events before the dblclick event; without
            // this debounce the row would toggle twice (net no-op) and the editor
            // would open in an unintentionally modified selection state.
            const timers = clickTimersRef.current;
            const existing = timers.get(row.id);
            if (existing !== undefined) clearTimeout(existing);
            timers.set(
              row.id,
              setTimeout(() => {
                timers.delete(row.id);
                toggleRowSelection(row.id);
              }, 250),
            );
          }}
          onDoubleClick={(e) => {
            e.stopPropagation();
            // Cancel the pending single-click selection so the row is not
            // inadvertently toggled.  Selecting and editing are separate
            // operations; opening the editor does not implicitly select the row.
            const timers = clickTimersRef.current;
            const existing = timers.get(row.id);
            if (existing !== undefined) {
              clearTimeout(existing);
              timers.delete(row.id);
            }
            onBeginEdit(row.id, "name", row.name);
          }}
          onKeyDown={(e: KeyboardEvent<HTMLSpanElement>) => {
            if (e.key === "Enter" || e.key === " ") {
              e.preventDefault();
              toggleRowSelection(row.id);
            }
            if (e.key === "F2") onBeginEdit(row.id, "name", row.name);
          }}
        >
          {row.name}
        </span>
        {duplicateIds?.has(row.id) === true && (
          <span className="field-error ingredients-table-duplicate">duplicate name</span>
        )}
      </span>
    );
  }

  function measurementBody(node: TreeNode) {
    const [row] = validateAndPassthrough(IngredientRow, node.data);
    if (editingMeasurementFor === row.id) {
      return (
        <MeasurementEditor
          value={row.default_measurement_value}
          initiallyOpen
          onCommit={(value) => {
            onSetMeasurementValue(row.id, value);
            setEditingMeasurementFor(null);
          }}
          onCancel={() => setEditingMeasurementFor(null)}
        />
      );
    }
    return (
      <span
        className="ingredients-table-editable"
        data-editable
        role="button"
        tabIndex={0}
        aria-label={`Edit default measurement for ${row.name}`}
        onClick={() => setEditingMeasurementFor(row.id)}
        onKeyDown={(e: KeyboardEvent<HTMLSpanElement>) => {
          if (e.key === "Enter" || e.key === " ") setEditingMeasurementFor(row.id);
        }}
      >
        {formatMeasurement(row.default_measurement_value)}
      </span>
    );
  }

  function labelsBody(node: TreeNode) {
    const [row] = validateAndPassthrough(IngredientRow, node.data);
    const pending = pendingEdits.get(pkey(row.id, "labels"));
    const display = row.labels.join(", ");
    if (pending !== undefined) {
      return (
        <LabelEditor
          selectedLabelNames={parseLabels(pending)}
          allLabelNames={allLabelNames}
          ariaLabel={`Edit labels for ${row.name}`}
          autoFocus
          onChange={(names) => onUpdateEdit(row.id, "labels", names.join(", "))}
          onCommit={() => onCommitEdit(row.id, "labels")}
          onCancel={() => onCancelEdit(row.id, "labels")}
        />
      );
    }
    return (
      <span
        className="ingredients-table-editable"
        data-editable
        role="button"
        tabIndex={0}
        aria-label={`Edit labels for ${row.name}`}
        onClick={() => onBeginEdit(row.id, "labels", display)}
        onKeyDown={(e: KeyboardEvent<HTMLSpanElement>) => {
          if (e.key === "Enter" || e.key === " ") onBeginEdit(row.id, "labels", display);
        }}
      >
        {display || <span className="ingredients-table-muted">—</span>}
      </span>
    );
  }

  function parentBody(node: TreeNode) {
    const [row] = validateAndPassthrough(IngredientRow, node.data);
    const pending = pendingEdits.get(pkey(row.id, "parent_name"));
    const display = row.parent_name || "— None —";
    if (pending !== undefined) {
      const pendingId = pending !== "" ? loadId(IngredientId, pending) : undefined;
      return (
        <AcceptOrCancelEditor
          cancelLabel="Cancel edit"
          acceptLabel="Confirm edit"
          onCancel={() => onCancelEdit(row.id, "parent_name")}
          onAccept={() => onCommitEdit(row.id, "parent_name")}
        >
          <span className="ingredients-table-editing" data-editing>
            <IngredientSelector
              value={pendingId}
              options={ingredients.filter((i) => i.id !== row.id)}
              labels={labels}
              onChange={(id) => onUpdateEdit(row.id, "parent_name", id ?? "")}
              ariaLabel={`Edit parent for ${row.name}`}
              placeholder="— None —"
              autoOpen
            />
            <div className="ingredients-table-edit-buttons">
              <button
                type="button"
                className="ingredients-table-cancel-btn"
                onClick={() => onCancelEdit(row.id, "parent_name")}
                aria-label="Cancel edit"
              >
                ↩
              </button>
              <button
                type="button"
                className="ingredients-table-confirm-btn"
                onClick={() => onCommitEdit(row.id, "parent_name")}
                aria-label="Confirm edit"
              >
                ✔︎
              </button>
            </div>
          </span>
        </AcceptOrCancelEditor>
      );
    }
    return (
      <span
        className="ingredients-table-editable"
        data-editable
        role="button"
        tabIndex={0}
        aria-label={`Edit parent for ${row.name}`}
        onClick={() => onBeginEdit(row.id, "parent_name", row.parent_id ?? "")}
        onKeyDown={(e: KeyboardEvent<HTMLSpanElement>) => {
          if (e.key === "Enter" || e.key === " ")
            onBeginEdit(row.id, "parent_name", row.parent_id ?? "");
        }}
      >
        {display}
      </span>
    );
  }

  // ---------------------------------------------------------------------------
  // Bulk actions
  // ---------------------------------------------------------------------------

  const selectedIds = useMemo(() => extractSelectedIds(selectionKeys), [selectionKeys]);

  function selectAllVisible(): void {
    const result: TreeTableSelectionKeysType = {};
    const [rows] = validateAndPassthrough(
      IngredientRows,
      treeNodes.map((n) => n.data),
    );
    collectVisibleKeys(rows, nameFilter, typeFilter, labelFilter, result);
    setSelectionKeys(result);
  }

  function handleDeleteConfirm(): void {
    onDelete?.(selectedIds);
    setSelectionKeys({});
    setShowDeleteConfirm(false);
  }

  function handleDeleteCancel(): void {
    setShowDeleteConfirm(false);
    deleteBtnRef.current?.focus();
  }

  // What the delete confirmation says will be affected: the recipes that use the selected
  // ingredients, and the ingredients left behind that have one of them as their parent.
  const deleteUsedByRecipes = showDeleteConfirm ? (recipesUsing?.(selectedIds) ?? []) : [];
  const deleteChildCount = showDeleteConfirm
    ? ingredients.filter(
        (i) =>
          i.parent_id !== undefined &&
          selectedIds.includes(i.parent_id) &&
          !selectedIds.includes(i.id),
      ).length
    : 0;

  function applyAddLabels(): void {
    if (bulkAddLabels.length > 0) {
      onAddLabels(selectedIds, bulkAddLabels);
      setBulkAddLabels([]);
    }
  }

  function applyRemoveLabels(): void {
    if (bulkRemoveLabels.length > 0) {
      onRemoveLabels(selectedIds, bulkRemoveLabels);
      setBulkRemoveLabels([]);
    }
  }

  // Accept the parent selection: sets the chosen parent, or clears it when no
  // parent is selected ("— None —"). Mirrors the inline parent editor's ✔︎.
  function applyBulkParent(): void {
    onBulkSetParent(
      selectedIds,
      bulkParentId !== "" ? loadId(IngredientId, bulkParentId) : undefined,
    );
    setBulkParentId("");
  }

  // ---------------------------------------------------------------------------
  // Render
  // ---------------------------------------------------------------------------

  return (
    <div className="ingredients-table-wrapper" role="region" aria-label="Ingredient list">
      <div className="ingredients-table-toolbar">
        <button
          type="button"
          className="ingredients-table-select-all-btn"
          onClick={selectAllVisible}
        >
          Select all
        </button>
        {selectedIds.length > 0 && (
          <button
            type="button"
            className="ingredients-table-clear-sel-btn"
            onClick={() => setSelectionKeys({})}
            aria-label="Clear selection"
          >
            Clear selection
          </button>
        )}
      </div>
      {selectedIds.length > 0 && (
        <div className="ingredients-table-bulk-bar" role="region" aria-label="Bulk actions">
          <div className="ingredients-table-bulk-header">
            <span className="ingredients-table-bulk-count">{selectedIds.length} selected</span>
            {onExport !== undefined && (
              <button
                type="button"
                className="ingredients-table-bulk-export"
                aria-label="Export selected ingredients"
                onClick={() => onExport(selectedIds)}
              >
                Export
              </button>
            )}
            {onDelete !== undefined && (
              <button
                ref={deleteBtnRef}
                type="button"
                className="ingredients-table-bulk-delete"
                aria-label="Delete selected ingredients"
                onClick={() => setShowDeleteConfirm(true)}
              >
                Delete
              </button>
            )}
            <button
              type="button"
              className="ingredients-table-bulk-clear"
              onClick={() => setSelectionKeys({})}
            >
              Clear
            </button>
          </div>

          <span className="ingredients-table-bulk-action">
            <span className="ingredients-table-bulk-fold-head">
              <span className="ingredients-table-bulk-label">Labels to add</span>
              {bulkAddLabels.length > 0 && (
                <span className="ingredients-table-bulk-fold-count">{bulkAddLabels.length}</span>
              )}
              <button
                type="button"
                className="ingredients-table-bulk-fold-toggle"
                aria-expanded={bulkAddExpanded}
                aria-label={`${bulkAddExpanded ? "Hide" : "Show"} labels to add`}
                onClick={() => setBulkAddExpanded((v) => !v)}
              >
                <span className="ingredients-table-bulk-fold-icon" aria-hidden="true">
                  {bulkAddExpanded ? "▲" : "▼"}
                </span>
              </button>
            </span>
            {bulkAddExpanded && (
              <LabelEditor
                selectedLabelNames={bulkAddLabels}
                allLabelNames={allLabelNames}
                ariaLabel="Labels to add"
                placeholder=""
                autoFocus
                commitAriaLabel="Apply add labels"
                commitDisabled={bulkAddLabels.length === 0}
                onChange={(names) => setBulkAddLabels(names)}
                onCommit={applyAddLabels}
                onCancel={() => setBulkAddLabels([])}
              />
            )}
          </span>

          <span className="ingredients-table-bulk-action">
            <span className="ingredients-table-bulk-fold-head">
              <span className="ingredients-table-bulk-label">Labels to remove</span>
              {bulkRemoveLabels.length > 0 && (
                <span className="ingredients-table-bulk-fold-count">{bulkRemoveLabels.length}</span>
              )}
              <button
                type="button"
                className="ingredients-table-bulk-fold-toggle"
                aria-expanded={bulkRemoveExpanded}
                aria-label={`${bulkRemoveExpanded ? "Hide" : "Show"} labels to remove`}
                onClick={() => setBulkRemoveExpanded((v) => !v)}
              >
                <span className="ingredients-table-bulk-fold-icon" aria-hidden="true">
                  {bulkRemoveExpanded ? "▲" : "▼"}
                </span>
              </button>
            </span>
            {bulkRemoveExpanded && (
              <LabelEditor
                selectedLabelNames={bulkRemoveLabels}
                allLabelNames={allLabelNames}
                ariaLabel="Labels to remove"
                placeholder=""
                autoFocus
                commitAriaLabel="Apply remove labels"
                commitDisabled={bulkRemoveLabels.length === 0}
                onChange={(names) => setBulkRemoveLabels(names)}
                onCommit={applyRemoveLabels}
                onCancel={() => setBulkRemoveLabels([])}
              />
            )}
          </span>

          <span className="ingredients-table-bulk-action ingredients-table-bulk-action--inline">
            <span className="ingredients-table-bulk-label">Set default measurement</span>
            <MeasurementEditor
              value={bulkMeasurement ?? DEFAULT_BULK_MEASUREMENT}
              onCommit={(value) => {
                setBulkMeasurement(value);
                onBulkSetMeasurementValue(selectedIds, value);
              }}
              onCancel={() => setBulkMeasurement(null)}
            />
          </span>

          <span className="ingredients-table-bulk-action ingredients-table-bulk-action--inline">
            <span className="ingredients-table-bulk-label">Set parent</span>
            <AcceptOrCancelEditor
              cancelLabel="Cancel parent change"
              acceptLabel="Accept parent change"
              onCancel={() => setBulkParentId("")}
              onAccept={applyBulkParent}
            >
              <span className="ingredients-table-editing" data-editing>
                <IngredientSelector
                  value={bulkParentId !== "" ? loadId(IngredientId, bulkParentId) : undefined}
                  options={ingredients}
                  labels={labels}
                  onChange={(id) => setBulkParentId(id ?? "")}
                  ariaLabel="Bulk parent"
                  placeholder="— None —"
                />
                <div className="ingredients-table-edit-buttons">
                  <button
                    type="button"
                    className="ingredients-table-cancel-btn"
                    onClick={() => setBulkParentId("")}
                    aria-label="Cancel parent change"
                  >
                    ↩
                  </button>
                  <button
                    type="button"
                    className="ingredients-table-confirm-btn"
                    onClick={applyBulkParent}
                    aria-label="Accept parent change"
                  >
                    ✔︎
                  </button>
                </div>
              </span>
            </AcceptOrCancelEditor>
          </span>
        </div>
      )}

      {showDeleteConfirm && (
        <Modal
          title={`Delete ${selectedIds.length} ingredient${selectedIds.length !== 1 ? "s" : ""}?`}
          ariaLabel="Confirm delete ingredients"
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
          {deleteUsedByRecipes.length > 0 ? (
            <>
              <p className="ingredients-table-delete-subtitle">
                {deleteUsedByRecipes.length} recipe
                {deleteUsedByRecipes.length !== 1 ? "s use" : " uses"}{" "}
                {selectedIds.length !== 1 ? "these ingredients" : "this ingredient"} and will no
                longer find {selectedIds.length !== 1 ? "them" : "it"}:
              </p>
              <ul className="ingredients-table-delete-list">
                {deleteUsedByRecipes.map((title, index) => (
                  <li key={`${index}-${title}`}>{title}</li>
                ))}
              </ul>
            </>
          ) : (
            <p className="ingredients-table-delete-subtitle">No recipes use these ingredients.</p>
          )}
          {deleteChildCount > 0 && (
            <p className="ingredients-table-delete-subtitle">
              {deleteChildCount} ingredient{deleteChildCount !== 1 ? "s" : ""} nested under{" "}
              {selectedIds.length !== 1 ? "them move" : "it moves"} up to the next parent.
            </p>
          )}
        </Modal>
      )}

      <TreeTable
        value={treeNodes}
        expandedKeys={expandedKeys}
        onToggle={(e) => setExpandedKeys(e.value)}
        selectionMode="checkbox"
        selectionKeys={selectionKeys}
        onSelectionChange={(e) => {
          if (typeof e.value === "object" && e.value !== null && !Array.isArray(e.value)) {
            setSelectionKeys(e.value as TreeTableSelectionKeysType);
          }
        }}
        onRowClick={handleRowClick}
        filters={treeFilters}
        filterMode="lenient"
        onFilter={noopFilter}
        tableClassName="ingredients-table-table"
        emptyMessage="No ingredients match the current filter."
      >
        <Column
          field="name"
          header="Name"
          expander
          sortable
          body={nameBody}
          filter
          filterMatchMode="contains"
          filterHeaderClassName="ingredients-table-filter-th"
          filterElement={
            <input
              type="text"
              className="ingredients-table-col-filter"
              value={nameFilter}
              onChange={(e) => setNameFilter(e.target.value)}
              placeholder="Filter by name…"
              id="ingredients-table-filter-name"
              aria-label="Filter by name"
            />
          }
        />
        <Column
          field="default_measurement_value"
          header="Default Value"
          sortable
          body={measurementBody}
          headerClassName="ingredients-table-col--measurement"
          bodyClassName="ingredients-table-col--measurement"
          filter
          filterMatchMode="custom"
          filterFunction={typeFilterFunction}
          filterHeaderClassName="ingredients-table-filter-th ingredients-table-col--measurement"
          filterElement={
            <MultiSelectFilter
              value={typeFilter}
              onChange={setTypeFilter}
              allOptions={MEASUREMENT_TYPES}
              ariaLabel="Filter by type"
            />
          }
        />
        <Column
          field="labels"
          header="Labels"
          body={labelsBody}
          filter
          filterMatchMode="custom"
          filterFunction={labelsFilterFunction}
          filterHeaderClassName="ingredients-table-filter-th"
          filterElement={
            <MultiSelectFilter
              value={labelFilter}
              onChange={setLabelFilter}
              allOptions={allLabelNames}
              ariaLabel="Filter by labels"
            />
          }
        />
        <Column
          field="parent_name"
          header="Parent"
          sortable
          body={parentBody}
          headerClassName="ingredients-table-col--parent"
          bodyClassName="ingredients-table-col--parent"
          filterHeaderClassName="ingredients-table-col--parent"
        />
      </TreeTable>
    </div>
  );
}

import { IngredientId, loadId, type Ingredient, type KitchenwareLabel } from "@recipe-book/shared";
import type { TreeNode } from "primereact/treenode";
import { TreeSelect, type TreeSelectChangeEvent } from "primereact/treeselect";
import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from "react";
import "../../styles/treeSelect.css";
import { buildIngredientTree, type IngredientRow } from "./buildIngredientTree.ts";
import type { ReadonlyDeep } from "type-fest";
import "./IngredientSelector.css";

export type IngredientSelectorProps = ReadonlyDeep<{
  value: IngredientId | undefined;
  options: Ingredient[];
  labels: KitchenwareLabel[];
  onChange: (id: IngredientId | undefined) => void;
  ariaLabel: string;
  placeholder?: string;
  /**
   * Focus the selector and open its panel when it mounts. For an inline editor opened by
   * tapping the value it edits, so one tap reaches the list (as the labels editor does)
   * and Escape / Enter reach the editor rather than the page.
   */
  autoOpen?: boolean;
}>;

function rowToNode(row: IngredientRow): TreeNode {
  return {
    key: row.id,
    label: row.name,
    data: row,
    children: row.subRows.length > 0 ? row.subRows.map(rowToNode) : undefined,
  };
}

export function IngredientSelector({
  value,
  options,
  labels,
  onChange,
  ariaLabel,
  placeholder = "— None —",
  autoOpen = false,
}: IngredientSelectorProps) {
  const uid = useId();
  const treeSelectRef = useRef<TreeSelect>(null);
  const treeNodes = useMemo(
    () => buildIngredientTree(options, labels).map(rowToNode),
    [options, labels],
  );

  // PrimeReact's overlay portal mounts the panel only in the render after its own mount, and
  // a panel opened before then skips the enter transition that positions it (it would sit
  // at the foot of the page). So `autoOpen` waits for that render before opening.
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);
  // Focus the trigger first, so closing the panel leaves focus inside the editor; opening
  // the panel then moves focus to its filter.
  useEffect(() => {
    if (!autoOpen || !mounted) return;
    treeSelectRef.current?.focus();
    treeSelectRef.current?.show();
  }, [autoOpen, mounted]);

  function handleChange(e: TreeSelectChangeEvent): void {
    const v = e.value;
    if (v === null || v === undefined || v === "") {
      onChange(undefined);
    } else if (typeof v === "string") {
      onChange(loadId(IngredientId, v));
    }
  }

  function handleKeyDown(e: KeyboardEvent<HTMLSpanElement>): void {
    if (e.key === "ArrowUp" || e.key === "ArrowDown") {
      e.stopPropagation();
    }
  }

  return (
    <span className="ingredient-selector-key-interceptor" onKeyDown={handleKeyDown}>
      <TreeSelect
        ref={treeSelectRef}
        value={value ?? null}
        options={treeNodes}
        onChange={handleChange}
        selectionMode="single"
        filter
        placeholder={placeholder}
        className="tree-select ingredient-selector-tree"
        panelClassName="tree-select-panel ingredient-selector-panel"
        inputId={`${uid}-selector`}
        ariaLabel={ariaLabel}
        appendTo={document.body}
      />
    </span>
  );
}

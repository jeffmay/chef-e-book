import { keyValueLabelName, parseKeyValueLabelName } from "@recipe-book/shared";
import { useMemo } from "react";
import type { ReadonlyDeep } from "type-fest";
import { InfoTip } from "../info_tip/InfoTip.tsx";
import { LabelEditor } from "../ingredients_table/LabelEditor.tsx";
import "./RecipeLabelsField.css";

export type RecipeLabelsFieldProps = ReadonlyDeep<{
  /** The names of the labels on the recipe, each `key:value`. */
  value: string[];
  /** The name of every label the book already has that can go on a recipe. */
  allLabelNames: string[];
  onChange: (names: string[]) => void;
}>;

const isKeyValueName = (name: string): boolean => parseKeyValueLabelName(name) !== undefined;

/**
 * Names in their canonical `key:value` form, without repeats, in order — which puts every value of
 * one key next to the others. A name that is not `key:value` is dropped.
 */
function canonicalNames(names: readonly string[]): string[] {
  const canonical = new Set<string>();
  for (const name of names) {
    const parsed = parseKeyValueLabelName(name);
    if (parsed !== undefined) canonical.add(keyValueLabelName(parsed.key, parsed.value));
  }
  return [...canonical].sort();
}

/**
 * Edits a recipe's labels: pick existing `key:value` labels or type a new one
 * (`cuisine:chinese`). A recipe may carry several values for one key — `category:dinner` and
 * `category:lunch` — and they are kept together, sorted. Nothing here touches the book: the
 * recipe editor turns the names into labels when the recipe is saved, so one Undo takes back both.
 */
export function RecipeLabelsField({ value, allLabelNames, onChange }: RecipeLabelsFieldProps) {
  const selected = useMemo(() => canonicalNames(value), [value]);
  const options = useMemo(() => canonicalNames(allLabelNames), [allLabelNames]);

  return (
    <span className="recipe-labels-field">
      <LabelEditor
        selectedLabelNames={selected}
        allLabelNames={options}
        ariaLabel="Recipe labels"
        isValidNewName={isKeyValueName}
        onChange={(names) => onChange(canonicalNames(names))}
      />
      <InfoTip
        label="What are recipe labels?"
        text="A label is a key:value pair, like cuisine:chinese. A recipe can have several values for the same key."
      />
    </span>
  );
}

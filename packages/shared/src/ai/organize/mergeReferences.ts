import type { ReadonlyDeep } from "type-fest";
import { copyMeasurement } from "../../import/importPlan.ts";
import { ingredientNameKey } from "../../names/nameKey.ts";
import type { IngredientId } from "../../types/kitchenware.ts";
import type { Measurement } from "../../types/measurement.ts";
import type { IngredientItem, RecipeVersion, Section, SectionItem } from "../../types/recipe.ts";
import { remapVersionReferences } from "../../types/sections.ts";

/** What happens to the references to one merged-away ingredient. */
export type MergedReference = {
  /** The ingredient they point at from now on. */
  target: IngredientId;
  /** Kept on each row that used the merged ingredient, so its words are not lost. */
  note?: string;
  /** The merged ingredient's default amount, given to rows that relied on it. */
  amount?: Measurement;
};

const wordKey = (word: string) => ingredientNameKey(word.replace(/[^\p{L}\p{M}\p{N}'’-]+/gu, ""));

/**
 * The words of `sourceName` that `targetName` does not say, as they were written ("for garnish").
 * Words are matched one for one: said twice in the source and once in the target, one is kept.
 * The whole name when they share none, and `undefined` when nothing is left over.
 */
export function mergeNote(sourceName: string, targetName: string): string | undefined {
  const unsaid = targetName.split(/\s+/).map(wordKey);
  const left = sourceName.split(/\s+/).filter((word) => {
    const at = unsaid.indexOf(wordKey(word));
    if (at === -1) return true;
    unsaid.splice(at, 1);
    return false;
  });
  const note = left
    .join(" ")
    .replace(/^[\s,;:()–-]+|[\s,;:()–-]+$/g, "")
    .trim();
  return note === "" ? undefined : note;
}

/**
 * A copy of a version with every reference to a merged-away ingredient pointed at its target. Rows
 * keep what the merge would otherwise lose: the extra words as a note, and the amount they showed.
 */
export function mergeVersionReferences(
  version: ReadonlyDeep<RecipeVersion>,
  merged: ReadonlyMap<string, MergedReference>,
): RecipeVersion {
  const targetOf = (id: IngredientId) => merged.get(id)?.target ?? id;

  function mergeRow(item: ReadonlyDeep<IngredientItem>): ReadonlyDeep<IngredientItem> {
    const reference = merged.get(item.ingredient_id);
    if (reference === undefined) return item;
    const { note, amount } = reference;
    return {
      ...item,
      ...(item.customAmount === undefined &&
        amount !== undefined && { customAmount: copyMeasurement(amount) }),
      ...(note !== undefined && { notes: [...(item.notes ?? []), note] }),
    };
  }

  function mergeItem(item: ReadonlyDeep<SectionItem>): ReadonlyDeep<SectionItem> {
    switch (item.kind) {
      case "ingredient":
        return mergeRow(item);
      case "container":
        return { ...item, contents: item.contents.map(mergeRow) };
      case "instruction":
        // One step may have named both the ingredient and what it is merged into
        return item.ingredient_ids === undefined
          ? item
          : { ...item, ingredient_ids: [...new Set(item.ingredient_ids.map(targetOf))] };
      case "section":
        return mergeSection(item);
      case "text_block":
        return item;
    }
  }

  function mergeSection(section: ReadonlyDeep<Section>): ReadonlyDeep<Section> {
    return { ...section, contents: section.contents.map(mergeItem) };
  }

  const annotated: ReadonlyDeep<RecipeVersion> = {
    ...version,
    ingredients: version.ingredients.map((row) => {
      const amount = merged.get(row.ingredient_id)?.amount;
      return row.amount === undefined && amount !== undefined ? { ...row, amount } : row;
    }),
    sections: version.sections.map(mergeSection),
  };
  return remapVersionReferences(annotated, { ingredient: targetOf, container: (id) => id });
}

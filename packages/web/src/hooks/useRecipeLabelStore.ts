import {
  deleteRecipeLabels as deleteRecipeLabelsInDoc,
  findOrCreateRecipeLabel,
  findOrCreateRecipeLabelByName,
  findRecipeLabelNameClash,
  getRecipeLabels,
  getRecipeLabelsYmap,
  removeLabelFromAllRecipes,
  type NameClash,
  type RecipeLabel,
  type RecipeLabelId,
} from "@recipe-book/shared";
import { useEffect, useState } from "react";
import { useBookDoc } from "../contexts/docContext.ts";

export interface RecipeLabelStore {
  /** Every `key:value` label in the book, sorted by name. */
  recipeLabels: RecipeLabel[];
  /** The label that already holds `name` (`key:value`), ignoring case and accents. */
  nameClash: (
    name: string,
    exclude?: RecipeLabelId | readonly RecipeLabelId[],
  ) => NameClash<RecipeLabelId> | undefined;
  /** Reuses the label that holds `key:value`, or creates it. Never clashes. */
  findOrCreate: (key: string, value: string) => RecipeLabelId;
  /** `findOrCreate` for a name a person typed; `undefined` when it is not a `key:value` pair. */
  findOrCreateByName: (name: string) => RecipeLabelId | undefined;
  /** Deletes the labels and takes them off every recipe, in one transaction. */
  deleteRecipeLabels: (ids: readonly RecipeLabelId[]) => void;
}

export function useRecipeLabelStore(): RecipeLabelStore {
  const { doc, whenSynced } = useBookDoc();
  const [recipeLabels, setRecipeLabels] = useState<RecipeLabel[]>(() => getRecipeLabels(doc));

  useEffect(() => {
    const map = getRecipeLabelsYmap(doc);
    const handler = () => setRecipeLabels(getRecipeLabels(doc));
    map.observe(handler);
    // Refresh once IndexedDB has finished loading existing data
    whenSynced.then(handler);
    return () => map.unobserve(handler);
  }, [doc, whenSynced]);

  return {
    recipeLabels,
    nameClash: (name, exclude) => findRecipeLabelNameClash(doc, name, exclude),
    findOrCreate: (key, value) => findOrCreateRecipeLabel(doc, key, value),
    findOrCreateByName: (name) => findOrCreateRecipeLabelByName(doc, name),
    deleteRecipeLabels(ids) {
      // One transaction, so deleting a label and taking it off every recipe is one undo step.
      doc.transact(() => {
        deleteRecipeLabelsInDoc(doc, ids);
        for (const id of ids) removeLabelFromAllRecipes(doc, id);
      });
    },
  };
}

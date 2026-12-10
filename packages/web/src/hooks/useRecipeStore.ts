import { useEffect, useState } from "react";
import {
  assertNotValidationError,
  type CreateRecipeInput,
  type Recipe,
  type RecipeId,
  type RecipeVersionRef,
  type SaveRecipeInput,
  copyRecipe,
  createRecipe,
  deleteRecipe,
  deleteRecipeVersions,
  deleteRecipes,
  getRecipe,
  getRecipeFolderYmap,
  getRecipeYmap,
  getRecipes,
  mergeRecipes,
  saveRecipe,
} from "@recipe-book/shared";
import type { RecipeFolderId } from "@recipe-book/shared";
import { useBookDoc } from "../contexts/docContext.ts";
import type { ReadonlyDeep } from "type-fest";

export interface RecipeStore {
  recipes: Recipe[];
  create: (input: ReadonlyDeep<Omit<CreateRecipeInput, "created_by">>) => Recipe;
  save: (recipeId: RecipeId, input: ReadonlyDeep<Omit<SaveRecipeInput, "created_by">>) => Recipe;
  copy: (recipeId: RecipeId, newTitle: string, newFolderId?: RecipeFolderId) => Recipe;
  remove: (recipeId: RecipeId) => void;
  removeAll: (recipeIds: readonly RecipeId[]) => void;
  /** Deletes single versions (a recipe may be left with none), in one transaction. */
  removeVersions: (refs: ReadonlyDeep<RecipeVersionRef[]>) => void;
  /** Deletes whole recipes and single versions of other recipes as one undo step. */
  removeRecipesAndVersions: (
    recipeIds: readonly RecipeId[],
    refs: ReadonlyDeep<RecipeVersionRef[]>,
  ) => void;
  merge: (recipeIds: readonly RecipeId[], newTitle: string, newFolderId?: RecipeFolderId) => Recipe;
}

export function useRecipeStore(): RecipeStore {
  const { doc, whenSynced } = useBookDoc();
  const [recipes, setRecipes] = useState<Recipe[]>(() => getRecipes(doc));

  useEffect(() => {
    const map = getRecipeYmap(doc);
    // The folder a recipe shows in depends on the folders too: removing one puts it at the top.
    const folderMap = getRecipeFolderYmap(doc);
    function update() {
      setRecipes(getRecipes(doc));
    }
    map.observe(update);
    folderMap.observe(update);
    whenSynced.then(() => setRecipes(getRecipes(doc)));
    return () => {
      map.unobserve(update);
      folderMap.unobserve(update);
    };
  }, [doc, whenSynced]);

  return {
    recipes,
    create: (input) => createRecipe(doc, { ...input /* created_by: userName */ }),
    save: (recipeId, input) => {
      saveRecipe(doc, recipeId, { ...input /* created_by: userName */ });
      const saved = getRecipe(doc, recipeId);
      assertNotValidationError(saved);
      return saved;
    },
    copy: (recipeId, newTitle, newFolderId) =>
      copyRecipe(doc, recipeId, newTitle, newFolderId /* userName */),
    remove: (recipeId) => deleteRecipe(doc, recipeId),
    removeAll: (recipeIds) => deleteRecipes(doc, recipeIds),
    removeVersions: (refs) => {
      deleteRecipeVersions(doc, refs);
    },
    removeRecipesAndVersions: (recipeIds, refs) => {
      doc.transact(() => {
        deleteRecipes(doc, recipeIds);
        deleteRecipeVersions(doc, refs);
      });
    },
    merge: (recipeIds, newTitle, newFolderId) =>
      mergeRecipes(doc, recipeIds, newTitle, newFolderId),
  };
}

/** Returns the most-recent version of a recipe, or undefined if none exist. */
export function latestVersion<R extends ReadonlyDeep<Recipe>>(
  recipe: R,
): R["versions"][number] | undefined {
  return recipe.versions.at(-1);
}

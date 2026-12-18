import {
  labelNameKey,
  versionIngredientIds,
  type IngredientId,
  type Recipe,
  type RecipeFolder,
  type RecipeFolderId,
  type RecipeId,
  type RecipeVersionId,
} from "@recipe-book/shared";
import type { ReadonlyDeep } from "type-fest";

/** Whether a version must use every selected ingredient, or just one of them. */
export type IngredientMatchMode = "any" | "all";

/** What the filter bar on the recipe page holds. Nothing here is stored; it resets with the page. */
export type BulkRecipeFilter = {
  /** Words that must all appear in the recipe's name or subtitle, or in the version's comment. */
  text: string;
  ingredient_ids: IngredientId[];
  ingredient_mode: IngredientMatchMode;
};

export const NO_RECIPE_FILTER = {
  text: "",
  ingredient_ids: [],
  ingredient_mode: "any",
} as const satisfies ReadonlyDeep<BulkRecipeFilter>;

/** What the filter lets through. When `active` is false everything shows and the sets are empty. */
export type RecipeFilterResult = {
  active: boolean;
  recipe_ids: Set<RecipeId>;
  version_ids: Set<RecipeVersionId>;
  /** The folders holding a shown recipe, at any depth (so the way down to it stays visible). */
  folder_ids: Set<RecipeFolderId>;
};

/** The words of `text`, compared the way names are: case, accents and spacing ignored. */
function textWords(text: string): string[] {
  const key = labelNameKey(text);
  return key === "" ? [] : key.split(" ");
}

export function isRecipeFilterActive(filter: ReadonlyDeep<BulkRecipeFilter>): boolean {
  return textWords(filter.text).length > 0 || filter.ingredient_ids.length > 0;
}

/**
 * Every folder that holds a recipe in `recipeIds` or sits above one, so a match never loses its
 * place in the tree. A recipe in a folder the book does not have counts as top level, and a loop
 * of parents cannot make this run forever.
 */
function foldersAbove(
  flatFolders: ReadonlyDeep<RecipeFolder[]>,
  recipes: ReadonlyDeep<Recipe[]>,
  recipeIds: ReadonlySet<RecipeId>,
): Set<RecipeFolderId> {
  const byId = new Map(flatFolders.map((f) => [f.id, f]));
  const shown = new Set<RecipeFolderId>();
  for (const recipe of recipes) {
    if (!recipeIds.has(recipe.id)) continue;
    let next = recipe.parent_folder_id;
    while (next !== undefined && !shown.has(next)) {
      const folder = byId.get(next);
      if (folder === undefined) break;
      shown.add(folder.id);
      next = folder.parent_folder_id;
    }
  }
  return shown;
}

/**
 * Works out which recipes, versions and folders the filter lets through.
 *
 * - **Text** matches a version when every word is in the recipe's title, subtitle or that
 *   version's comment (its description), so "pasta gluten" can find a recipe by its name and a
 *   version by its comment. A recipe whose name has all the words shows every version.
 * - **Ingredients** match a version by every ingredient it refers to (see `versionIngredientIds`):
 *   "any" needs one of the selected ingredients, "all" needs every one. Ingredients are matched by
 *   id, so a child ingredient does not count as its parent.
 * - A recipe shows when one of its versions does. A recipe with no versions has nothing to match
 *   an ingredient against, so it shows only for a text match and no selected ingredient.
 * - A folder shows when a shown recipe is in it or beneath it. Folder names are not searched.
 */
export function filterRecipes(
  filter: ReadonlyDeep<BulkRecipeFilter>,
  recipes: ReadonlyDeep<Recipe[]>,
  flatFolders: ReadonlyDeep<RecipeFolder[]>,
): RecipeFilterResult {
  const words = textWords(filter.text);
  const wanted = new Set<IngredientId>(filter.ingredient_ids);
  if (words.length === 0 && wanted.size === 0) {
    return { active: false, recipe_ids: new Set(), version_ids: new Set(), folder_ids: new Set() };
  }

  const hasWords = (haystack: string) => {
    const key = labelNameKey(haystack);
    return words.every((word) => key.includes(word));
  };
  const usesIngredients = (ids: ReadonlySet<IngredientId>) =>
    wanted.size === 0 ||
    (filter.ingredient_mode === "all"
      ? [...wanted].every((id) => ids.has(id))
      : [...wanted].some((id) => ids.has(id)));

  const recipeIds = new Set<RecipeId>();
  const versionIds = new Set<RecipeVersionId>();
  for (const recipe of recipes) {
    const heading = `${recipe.title} ${recipe.subtitle ?? ""}`;
    for (const version of recipe.versions) {
      if (
        hasWords(`${heading} ${version.description}`) &&
        usesIngredients(versionIngredientIds(version))
      ) {
        recipeIds.add(recipe.id);
        versionIds.add(version.id);
      }
    }
    if (recipe.versions.length === 0 && wanted.size === 0 && hasWords(heading)) {
      recipeIds.add(recipe.id);
    }
  }
  return {
    active: true,
    recipe_ids: recipeIds,
    version_ids: versionIds,
    folder_ids: foldersAbove(flatFolders, recipes, recipeIds),
  };
}

/**
 * The folder tree cut down to the folders in `keep`, each with only its kept children. The folders
 * themselves are shared with the tree it is given; only the `children` lists are new.
 */
export function pruneFolderTree(
  folders: readonly RecipeFolder[],
  keep: ReadonlySet<RecipeFolderId>,
): RecipeFolder[] {
  return folders
    .filter((folder) => keep.has(folder.id))
    .map((folder) => ({ ...folder, children: pruneFolderTree(folder.children ?? [], keep) }));
}

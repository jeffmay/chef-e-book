import type * as Y from "yjs";
import type { ReadonlyDeep } from "type-fest";
import type { Recipe } from "../types/recipe.ts";
import type { RecipeFolder, RecipeFolderId } from "../types/recipeFolder.ts";
import {
  getRecipeFoldersFlat,
  getRecipeFolderYmap,
  putRecipeFolder,
  repairFolderParents,
} from "./recipeFolderStore.ts";
import { deleteRecipes, getRecipes, getRecipeYmap } from "./recipeStore.ts";

/** What happens to the subfolders and recipes inside a folder that is deleted. */
export type FolderContents =
  | {
      kind: "move";
      /**
       * Where they go: `parent` is each folder's own parent (its nearest ancestor that is not
       * itself deleted), `root` is the top level, `folder` is one chosen folder.
       */
      to: { kind: "parent" } | { kind: "root" } | { kind: "folder"; folder_id: RecipeFolderId };
    }
  | { kind: "delete" };

type FolderLike = ReadonlyDeep<Pick<RecipeFolder, "id" | "parent_folder_id">>;
type RecipeLike = ReadonlyDeep<Pick<Recipe, "parent_folder_id">>;

/**
 * `ids` together with every folder nested anywhere beneath them. Safe on a loop of parents: each
 * folder is added once, and the folders in a loop all count as beneath each other.
 */
export function folderDescendantIds(
  folders: readonly FolderLike[],
  ids: readonly RecipeFolderId[],
): Set<RecipeFolderId> {
  const all = new Set<RecipeFolderId>(ids);
  let grew = true;
  while (grew) {
    grew = false;
    for (const folder of folders) {
      if (
        folder.parent_folder_id !== undefined &&
        all.has(folder.parent_folder_id) &&
        !all.has(folder.id)
      ) {
        all.add(folder.id);
        grew = true;
      }
    }
  }
  return all;
}

/**
 * What is inside `ids`, for a confirmation to describe. With `move`, the folders and recipes
 * directly in them that would be re-homed; with `delete`, everything that would go (folders
 * nested anywhere beneath them, and the recipes in any of those).
 */
export function countFolderContents(
  folders: readonly FolderLike[],
  recipes: readonly RecipeLike[],
  ids: readonly RecipeFolderId[],
  mode: FolderContents["kind"],
): { subfolders: number; recipes: number } {
  const chosen = new Set<RecipeFolderId>(ids);
  const doomed = mode === "delete" ? folderDescendantIds(folders, ids) : chosen;
  const inside = (parent: RecipeFolderId | undefined) => parent !== undefined && doomed.has(parent);
  return {
    subfolders: folders.filter((f) => !chosen.has(f.id) && inside(f.parent_folder_id)).length,
    recipes: recipes.filter((r) => inside(r.parent_folder_id)).length,
  };
}

/**
 * Deletes folders in one transaction (one Undo step), dealing with what is inside them:
 * `delete` also deletes every nested folder and every recipe in any of them; `move` re-homes the
 * subfolders and recipes that stay (see {@link FolderContents}). Unknown ids are skipped.
 * @returns how many folders and recipes were deleted.
 */
export function deleteRecipeFolders(
  doc: Y.Doc,
  ids: readonly RecipeFolderId[],
  contents: ReadonlyDeep<FolderContents>,
): { folders: number; recipes: number } {
  const flat = getRecipeFoldersFlat(doc);
  const known = new Set<RecipeFolderId>(flat.map((f) => f.id));
  const requested = ids.filter((id) => known.has(id));
  if (requested.length === 0) return { folders: 0, recipes: 0 };

  const doomed =
    contents.kind === "delete" ? folderDescendantIds(flat, requested) : new Set(requested);
  const parentOf = new Map<RecipeFolderId, RecipeFolderId | undefined>(
    flat.map((f) => [f.id, f.parent_folder_id]),
  );

  /** The closest ancestor of `start` (itself included) that is not being deleted. */
  function survivingAncestor(start: RecipeFolderId | undefined): RecipeFolderId | undefined {
    const seen = new Set<RecipeFolderId>();
    let current = start;
    while (current !== undefined && doomed.has(current) && !seen.has(current)) {
      seen.add(current);
      current = parentOf.get(current);
    }
    return current !== undefined && doomed.has(current) ? undefined : current;
  }

  // Folders that cannot take anything in: the deleted ones, and everything beneath them. A
  // surviving subfolder is itself being moved, so moving into it (or below it) would make a loop.
  const unavailable = folderDescendantIds(flat, requested);

  function newParent(oldParent: RecipeFolderId): RecipeFolderId | undefined {
    if (contents.kind === "move" && contents.to.kind === "root") return undefined;
    if (contents.kind === "move" && contents.to.kind === "folder") {
      const chosen = contents.to.folder_id;
      if (known.has(chosen) && !unavailable.has(chosen)) return chosen;
    }
    return survivingAncestor(oldParent);
  }

  const recipes = getRecipes(doc);
  let deletedRecipes = 0;
  doc.transact(() => {
    const inDoomed = (parent: RecipeFolderId | undefined): parent is RecipeFolderId =>
      parent !== undefined && doomed.has(parent);
    repairFolderParents(doc);

    if (contents.kind === "delete") {
      const recipeIds = recipes.filter((r) => inDoomed(r.parent_folder_id)).map((r) => r.id);
      deleteRecipes(doc, recipeIds);
      deletedRecipes = recipeIds.length;
    } else {
      for (const folder of flat) {
        if (doomed.has(folder.id) || !inDoomed(folder.parent_folder_id)) continue;
        const { parent_folder_id, ...rest } = folder;
        const parent = newParent(parent_folder_id);
        putRecipeFolder(doc, {
          ...rest,
          ...(parent !== undefined && { parent_folder_id: parent }),
        });
      }
      const recipeMap = getRecipeYmap(doc);
      for (const recipe of recipes) {
        if (!inDoomed(recipe.parent_folder_id)) continue;
        const { parent_folder_id, ...rest } = recipe;
        const parent = newParent(parent_folder_id);
        recipeMap.set(recipe.id, {
          ...rest,
          ...(parent !== undefined && { parent_folder_id: parent }),
        });
      }
    }

    const folderMap = getRecipeFolderYmap(doc);
    for (const id of doomed) folderMap.delete(id);
  });
  return { folders: doomed.size, recipes: deletedRecipes };
}

import type * as Y from "yjs";
import type { ReadonlyDeep } from "type-fest";
import { randomId } from "../types/ids.ts";
import type { Recipe, RecipeId } from "../types/recipe.ts";
import { type RecipeFolder, RecipeFolderId } from "../types/recipeFolder.ts";
import { folderDescendantIds } from "./recipeFolderDeletion.ts";
import { getRecipeFoldersFlat, putRecipeFolder, repairFolderParents } from "./recipeFolderStore.ts";
import { getRecipes, getRecipeYmap } from "./recipeStore.ts";

/**
 * What happens to the unselected contents of a selected folder:
 * `move_to_parent` takes the folder away without them, so they move up to the folder it left;
 * `clone_folders` leaves them where they are, and recreates the folders they are in at the
 * destination to hold what was selected.
 */
export type OrphanHandling = "move_to_parent" | "clone_folders";

/** What was selected, and where it is going (`undefined` is the top level). */
export type MoveSelection = {
  folder_ids: RecipeFolderId[];
  recipe_ids: RecipeId[];
  destination: RecipeFolderId | undefined;
};

type FolderLike = ReadonlyDeep<Pick<RecipeFolder, "id" | "parent_folder_id">>;
type RecipeLike = ReadonlyDeep<Pick<Recipe, "id" | "parent_folder_id">>;

/**
 * Works out what actually moves. A selected item inside a selected folder travels with that
 * folder; one with no selected folder above it goes to the destination. A selected folder that is
 * already in the destination (and has no selected folder above it) goes nowhere, and neither does
 * anything inside it.
 */
function planMove(
  folders: readonly FolderLike[],
  recipes: readonly RecipeLike[],
  selection: ReadonlyDeep<MoveSelection>,
) {
  const parentOf = new Map<RecipeFolderId, RecipeFolderId | undefined>(
    folders.map((f) => [f.id, f.parent_folder_id]),
  );
  const selected = new Set(selection.folder_ids.filter((id) => parentOf.has(id)));
  const selectedRecipes = new Set<RecipeId>(selection.recipe_ids);

  /** The closest folder from `start` upwards (itself included) that `matches`. */
  function closest(
    start: RecipeFolderId | undefined,
    matches: (id: RecipeFolderId) => boolean,
  ): RecipeFolderId | undefined {
    // `seen` guards against a loop in the data, which concurrent moves can produce.
    const seen = new Set<RecipeFolderId>();
    let current = start;
    while (current !== undefined && !seen.has(current)) {
      if (matches(current)) return current;
      seen.add(current);
      current = parentOf.get(current);
    }
    return undefined;
  }
  const selectedAbove = (start: RecipeFolderId | undefined) =>
    closest(start, (id) => selected.has(id));

  const alreadyThere = [...selected].filter(
    (id) =>
      parentOf.get(id) === selection.destination && selectedAbove(parentOf.get(id)) === undefined,
  );
  const staying = folderDescendantIds(folders, alreadyThere);
  const moving = new Set([...selected].filter((id) => !staying.has(id)));
  const movingRecipes = new Set(
    recipes
      .filter(
        (r) =>
          selectedRecipes.has(r.id) &&
          !(r.parent_folder_id !== undefined && staying.has(r.parent_folder_id)),
      )
      .map((r) => r.id),
  );

  /** Whether anything at any depth inside `id` was left unselected. */
  function leavesSomethingBehind(id: RecipeFolderId): boolean {
    const subtree = folderDescendantIds(folders, [id]);
    return (
      [...subtree].some((f) => !selected.has(f)) ||
      recipes.some(
        (r) =>
          r.parent_folder_id !== undefined &&
          subtree.has(r.parent_folder_id) &&
          !selectedRecipes.has(r.id),
      )
    );
  }
  const incomplete = new Set([...moving].filter(leavesSomethingBehind));

  return { moving, movingRecipes, incomplete, closest, selectedAbove };
}

/**
 * The selected folders that would move without all of their contents, which is when the user has
 * to choose an {@link OrphanHandling}.
 */
export function findIncompleteFolders(
  folders: readonly FolderLike[],
  recipes: readonly RecipeLike[],
  selection: ReadonlyDeep<MoveSelection>,
): RecipeFolderId[] {
  return [...planMove(folders, recipes, selection).incomplete];
}

/**
 * Moves the selected folders and recipes to the destination in one transaction (one Undo step).
 * Nothing but `parent_folder_id` changes on what moves. Ids the book does not have (deleted on
 * another device while they were ticked here) are skipped with a warning.
 * @throws if the destination does not exist, or is a selected folder or inside one.
 */
export function moveRecipesAndFolders(
  doc: Y.Doc,
  selection: ReadonlyDeep<MoveSelection>,
  orphans: OrphanHandling,
): void {
  const flat = getRecipeFoldersFlat(doc);
  const byId = new Map(flat.map((f) => [f.id, f]));
  const { destination } = selection;
  if (
    destination !== undefined &&
    (!byId.has(destination) || folderDescendantIds(flat, selection.folder_ids).has(destination))
  ) {
    throw new Error("The destination folder is missing, or is one of the folders being moved");
  }

  const recipes = getRecipes(doc);
  const recipeIds = new Set(recipes.map((r) => r.id));
  const unknown = [
    ...selection.folder_ids.filter((id) => !byId.has(id)),
    ...selection.recipe_ids.filter((id) => !recipeIds.has(id)),
  ];
  if (unknown.length > 0) {
    console.warn(`Not moving ids that are no longer in the book: ${unknown.join(", ")}`);
  }
  const { moving, movingRecipes, incomplete, closest, selectedAbove } = planMove(
    flat,
    recipes,
    selection,
  );
  const recipeMap = getRecipeYmap(doc);

  function putFolderIn(
    folder: ReadonlyDeep<Omit<RecipeFolder, "children">>,
    parent: RecipeFolderId | undefined,
  ): void {
    const { parent_folder_id: _, tags, manual_order, ...rest } = folder;
    putRecipeFolder(doc, {
      ...rest,
      tags: [...tags],
      ...(manual_order !== undefined && { manual_order: [...manual_order] }),
      ...(parent !== undefined && { parent_folder_id: parent }),
    });
  }

  function putRecipeIn(recipe: Recipe, parent: RecipeFolderId | undefined): void {
    if (parent === recipe.parent_folder_id) return;
    const { parent_folder_id: _, ...rest } = recipe;
    recipeMap.set(recipe.id, {
      ...rest,
      ...(parent !== undefined && { parent_folder_id: parent }),
    });
  }

  function moveOrphansToParent(): void {
    const inMoving = (id: RecipeFolderId | undefined) => id !== undefined && moving.has(id);
    /** Where something left behind by `from` ends up: the nearest folder that is not leaving. */
    const leftBehind = (from: RecipeFolderId | undefined) => closest(from, (id) => !moving.has(id));

    for (const folder of flat) {
      const from = folder.parent_folder_id;
      if (moving.has(folder.id)) {
        const parent = selectedAbove(from) ?? destination;
        if (parent !== from) putFolderIn(folder, parent);
      } else if (inMoving(from)) {
        putFolderIn(folder, leftBehind(from));
      }
    }
    for (const recipe of recipes) {
      const from = recipe.parent_folder_id;
      if (movingRecipes.has(recipe.id)) {
        putRecipeIn(recipe, selectedAbove(from) ?? destination);
      } else if (inMoving(from)) {
        putRecipeIn(recipe, leftBehind(from));
      }
    }
  }

  function cloneFolders(): void {
    const clones = new Map<RecipeFolderId, RecipeFolderId>();

    /** The folder that holds, at the destination, what was selected out of `id`. */
    function counterpart(id: RecipeFolderId): RecipeFolderId {
      const source = byId.get(id);
      if (source === undefined || (moving.has(id) && !incomplete.has(id))) return id;
      const existing = clones.get(id);
      if (existing !== undefined) return existing;
      const cloneId = randomId(RecipeFolderId);
      clones.set(id, cloneId);
      // The original's `manual_order` names what stayed behind, so the clone starts without one.
      const { manual_order: _, ...rest } = source;
      putFolderIn({ ...rest, id: cloneId }, placeFor(source.parent_folder_id));
      return cloneId;
    }

    /** The new parent of something selected that is currently in `from`. */
    function placeFor(from: RecipeFolderId | undefined): RecipeFolderId | undefined {
      if (from === undefined || selectedAbove(from) === undefined) return destination;
      return counterpart(from);
    }

    for (const folder of flat) {
      if (!moving.has(folder.id)) continue;
      // An incomplete folder stays to hold what was not selected; its clone does the moving.
      if (incomplete.has(folder.id)) {
        counterpart(folder.id);
        continue;
      }
      const parent = placeFor(folder.parent_folder_id);
      if (parent !== folder.parent_folder_id) putFolderIn(folder, parent);
    }
    for (const recipe of recipes) {
      if (movingRecipes.has(recipe.id)) putRecipeIn(recipe, placeFor(recipe.parent_folder_id));
    }
  }

  doc.transact(() => {
    repairFolderParents(doc);
    if (orphans === "move_to_parent") moveOrphansToParent();
    else cloneFolders();
  });
}

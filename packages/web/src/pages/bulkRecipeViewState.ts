import {
  Companion,
  loadId,
  type Recipe,
  type RecipeFolder,
  RecipeFolderId,
  RecipeId,
} from "@recipe-book/shared";
import { type } from "arktype";
import type { ReadonlyDeep } from "type-fest";
import type { ExpandCollapseAllAction } from "../components/expand_collapse_all_button/ExpandCollapseAllButton.tsx";

/** `localStorage` key holding the BulkRecipeEditorPage tree state for this device. */
export const BULK_RECIPE_VIEW_KEY = "chefe_bulk_recipe_view" as const;

/**
 * The expanded/collapsed shape of the recipe tree, as stored on this device.
 *
 * Collapsed ids are stored rather than expanded ones so that the *empty* state — which is
 * what a device with nothing stored starts from — means "fully expanded". It also means a
 * folder or recipe created later starts expanded like everything else, instead of having to
 * be added to a stored expanded set that predates it.
 *
 * Ids are stored as plain strings: they are branded when read back out, and a stored id
 * whose folder/recipe has since been deleted is simply never matched.
 */
export const BulkRecipeViewState = Companion(
  "BulkRecipeViewState",
  type({
    root_collapsed: "boolean",
    collapsed_folder_ids: "string[]",
    collapsed_recipe_ids: "string[]",
  }),
);

export type BulkRecipeViewState = typeof BulkRecipeViewState.type.infer;

/** The default view: the root, every folder, and every recipe expanded. */
export function fullyExpandedBulkRecipeView(): BulkRecipeViewState {
  return { root_collapsed: false, collapsed_folder_ids: [], collapsed_recipe_ids: [] };
}

export function collapsedFolderIds(
  viewState: ReadonlyDeep<BulkRecipeViewState>,
): ReadonlySet<RecipeFolderId> {
  return new Set(viewState.collapsed_folder_ids.map((id) => loadId(RecipeFolderId, id)));
}

export function collapsedRecipeIds(
  viewState: ReadonlyDeep<BulkRecipeViewState>,
): ReadonlySet<RecipeId> {
  return new Set(viewState.collapsed_recipe_ids.map((id) => loadId(RecipeId, id)));
}

function toggleId(ids: readonly string[], id: string): string[] {
  return ids.includes(id) ? ids.filter((existing) => existing !== id) : [...ids, id];
}

export function toggleRootCollapsed(
  viewState: ReadonlyDeep<BulkRecipeViewState>,
): BulkRecipeViewState {
  return { ...toMutable(viewState), root_collapsed: !viewState.root_collapsed };
}

export function toggleFolderCollapsed(
  viewState: ReadonlyDeep<BulkRecipeViewState>,
  folderId: RecipeFolderId,
): BulkRecipeViewState {
  return {
    ...toMutable(viewState),
    collapsed_folder_ids: toggleId(viewState.collapsed_folder_ids, folderId),
  };
}

export function toggleRecipeCollapsed(
  viewState: ReadonlyDeep<BulkRecipeViewState>,
  recipeId: RecipeId,
): BulkRecipeViewState {
  return {
    ...toMutable(viewState),
    collapsed_recipe_ids: toggleId(viewState.collapsed_recipe_ids, recipeId),
  };
}

/** The folders (at any depth) and recipes below a folder, or all of them for the root. */
function idsBelow(
  parentId: RecipeFolderId | undefined,
  flatFolders: ReadonlyDeep<RecipeFolder[]>,
  recipes: ReadonlyDeep<Recipe[]>,
): { folderIds: ReadonlySet<RecipeFolderId>; recipeIds: readonly RecipeId[] } {
  const folderIds = new Set<RecipeFolderId>();
  let frontier: (RecipeFolderId | undefined)[] = [parentId];
  while (frontier.length > 0) {
    const next: RecipeFolderId[] = [];
    for (const folder of flatFolders) {
      if (frontier.includes(folder.parent_folder_id) && !folderIds.has(folder.id)) {
        folderIds.add(folder.id);
        next.push(folder.id);
      }
    }
    frontier = next;
  }
  // Recipes sit directly in one of those folders or in `parentId` itself (anywhere, for the root).
  const recipeIds = recipes
    .filter((r) =>
      parentId === undefined
        ? true
        : r.parent_folder_id === parentId ||
          (r.parent_folder_id !== undefined && folderIds.has(r.parent_folder_id)),
    )
    .map((r) => r.id);
  return { folderIds, recipeIds };
}

/**
 * Collapses everything below a folder (or below the virtual root when `parentId` is
 * `undefined`): every subfolder at any depth, and every recipe directly in or beneath it, so
 * its versions are hidden. The folder itself keeps its own expanded state, so what you see
 * after pressing it is one level of collapsed rows.
 *
 * Ids already collapsed stay collapsed (the result never lists an id twice), and a loop in
 * the `parent_folder_id` links cannot make it run forever.
 */
export function collapseAllBelow(
  viewState: ReadonlyDeep<BulkRecipeViewState>,
  parentId: RecipeFolderId | undefined,
  flatFolders: ReadonlyDeep<RecipeFolder[]>,
  recipes: ReadonlyDeep<Recipe[]>,
): BulkRecipeViewState {
  const { folderIds, recipeIds } = idsBelow(parentId, flatFolders, recipes);
  return {
    ...toMutable(viewState),
    collapsed_folder_ids: [...new Set([...viewState.collapsed_folder_ids, ...folderIds])],
    collapsed_recipe_ids: [...new Set([...viewState.collapsed_recipe_ids, ...recipeIds])],
  };
}

/**
 * The reverse of `collapseAllBelow`: expands every subfolder and every recipe below a folder
 * (or the virtual root when `parentId` is `undefined`), so all of their versions show.
 *
 * The folder itself is expanded too — pressing this on a collapsed folder would otherwise
 * change nothing you can see. Rows outside it are left as they were.
 */
export function expandAllBelow(
  viewState: ReadonlyDeep<BulkRecipeViewState>,
  parentId: RecipeFolderId | undefined,
  flatFolders: ReadonlyDeep<RecipeFolder[]>,
  recipes: ReadonlyDeep<Recipe[]>,
): BulkRecipeViewState {
  const { folderIds, recipeIds } = idsBelow(parentId, flatFolders, recipes);
  const expandedFolders = new Set<string>(folderIds);
  if (parentId !== undefined) expandedFolders.add(parentId);
  const expandedRecipes = new Set<string>(recipeIds);
  return {
    root_collapsed: parentId === undefined ? false : viewState.root_collapsed,
    collapsed_folder_ids: viewState.collapsed_folder_ids.filter((id) => !expandedFolders.has(id)),
    collapsed_recipe_ids: viewState.collapsed_recipe_ids.filter((id) => !expandedRecipes.has(id)),
  };
}

/**
 * Which action the collapse/expand icon on a folder (or the root, `parentId` `undefined`) offers:
 *
 * - `"collapse_all"` while the row is open and something below it is still open;
 * - `"expand_all"` otherwise — the row is itself collapsed, or everything below already is;
 * - `undefined` when there is nothing below worth toggling, so the row shows no icon.
 *
 * A recipe with no versions has nothing to collapse, so it does not count either way (otherwise
 * it would pin the icon on "collapse" forever, since pressing it can never change that).
 */
export function expandCollapseAllAction(
  viewState: ReadonlyDeep<BulkRecipeViewState>,
  parentId: RecipeFolderId | undefined,
  flatFolders: ReadonlyDeep<RecipeFolder[]>,
  recipes: ReadonlyDeep<Recipe[]>,
): ExpandCollapseAllAction | undefined {
  const { folderIds, recipeIds } = idsBelow(parentId, flatFolders, recipes);
  const collapsibleRecipeIds = recipes
    .filter((r) => r.versions.length > 0 && recipeIds.includes(r.id))
    .map((r) => r.id);
  if (folderIds.size === 0 && collapsibleRecipeIds.length === 0) return undefined;
  const selfCollapsed =
    parentId === undefined
      ? viewState.root_collapsed
      : viewState.collapsed_folder_ids.includes(parentId);
  if (selfCollapsed) return "expand_all";
  const anyOpen =
    [...folderIds].some((id) => !viewState.collapsed_folder_ids.includes(id)) ||
    collapsibleRecipeIds.some((id) => !viewState.collapsed_recipe_ids.includes(id));
  return anyOpen ? "collapse_all" : "expand_all";
}

function toMutable(viewState: ReadonlyDeep<BulkRecipeViewState>): BulkRecipeViewState {
  return {
    root_collapsed: viewState.root_collapsed,
    collapsed_folder_ids: [...viewState.collapsed_folder_ids],
    collapsed_recipe_ids: [...viewState.collapsed_recipe_ids],
  };
}

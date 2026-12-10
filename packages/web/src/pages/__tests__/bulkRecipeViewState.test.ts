import {
  fixedId,
  type Recipe,
  type RecipeFolder,
  RecipeFolderId,
  RecipeId,
  RecipeVersionId,
} from "@recipe-book/shared";
import { type } from "arktype";
import { describe, expect, it } from "vitest";
import {
  BulkRecipeViewState,
  collapseAllBelow,
  collapsedFolderIds,
  collapsedRecipeIds,
  expandAllBelow,
  expandCollapseAllAction,
  fullyExpandedBulkRecipeView,
  toggleFolderCollapsed,
  toggleRecipeCollapsed,
  toggleRootCollapsed,
} from "../bulkRecipeViewState.ts";

const MAINS = fixedId(RecipeFolderId, "mains");
const SOUPS = fixedId(RecipeFolderId, "soups");
const PIE = fixedId(RecipeId, "pie");

describe("fullyExpandedBulkRecipeView", () => {
  it("collapses nothing, so every folder and recipe starts expanded", () => {
    const viewState = fullyExpandedBulkRecipeView();
    expect(viewState.root_collapsed).toBe(false);
    expect(collapsedFolderIds(viewState).size).toBe(0);
    expect(collapsedRecipeIds(viewState).size).toBe(0);
  });

  it("validates against the schema", () => {
    expect(BulkRecipeViewState.type(fullyExpandedBulkRecipeView())).not.toBeInstanceOf(type.errors);
  });
});

describe("toggleRootCollapsed", () => {
  it("collapses then re-expands the root", () => {
    const collapsed = toggleRootCollapsed(fullyExpandedBulkRecipeView());
    expect(collapsed.root_collapsed).toBe(true);
    expect(toggleRootCollapsed(collapsed).root_collapsed).toBe(false);
  });

  it("leaves the collapsed folder and recipe lists alone", () => {
    const withFolder = toggleFolderCollapsed(fullyExpandedBulkRecipeView(), MAINS);
    expect(collapsedFolderIds(toggleRootCollapsed(withFolder))).toEqual(new Set([MAINS]));
  });
});

describe("toggleFolderCollapsed", () => {
  it("adds then removes the folder id", () => {
    const collapsed = toggleFolderCollapsed(fullyExpandedBulkRecipeView(), MAINS);
    expect(collapsedFolderIds(collapsed)).toEqual(new Set([MAINS]));
    expect(collapsedFolderIds(toggleFolderCollapsed(collapsed, MAINS)).size).toBe(0);
  });

  it("keeps other collapsed folders", () => {
    const both = toggleFolderCollapsed(
      toggleFolderCollapsed(fullyExpandedBulkRecipeView(), MAINS),
      SOUPS,
    );
    expect(collapsedFolderIds(both)).toEqual(new Set([MAINS, SOUPS]));
    expect(collapsedFolderIds(toggleFolderCollapsed(both, MAINS))).toEqual(new Set([SOUPS]));
  });

  it("does not mutate the state it was given", () => {
    const original = fullyExpandedBulkRecipeView();
    toggleFolderCollapsed(original, MAINS);
    expect(original.collapsed_folder_ids).toEqual([]);
  });
});

describe("toggleRecipeCollapsed", () => {
  it("adds then removes the recipe id", () => {
    const collapsed = toggleRecipeCollapsed(fullyExpandedBulkRecipeView(), PIE);
    expect(collapsedRecipeIds(collapsed)).toEqual(new Set([PIE]));
    expect(collapsedRecipeIds(toggleRecipeCollapsed(collapsed, PIE)).size).toBe(0);
  });

  it("does not touch the collapsed folder list", () => {
    const withFolder = toggleFolderCollapsed(fullyExpandedBulkRecipeView(), MAINS);
    expect(collapsedFolderIds(toggleRecipeCollapsed(withFolder, PIE))).toEqual(new Set([MAINS]));
  });
});

describe("collapseAllBelow", () => {
  const STEWS = fixedId(RecipeFolderId, "stews");
  const DESSERTS = fixedId(RecipeFolderId, "desserts");
  const CAKE = fixedId(RecipeId, "cake");
  const BROTH = fixedId(RecipeId, "broth");
  const TOP = fixedId(RecipeId, "top");

  function folder(id: RecipeFolderId, parent?: RecipeFolderId): RecipeFolder {
    return {
      id,
      name: id,
      tags: [],
      sort_order: "alphabetical",
      ...(parent !== undefined && { parent_folder_id: parent }),
    };
  }
  // Soups > Stews, and Desserts beside Soups; Soups, Stews and Desserts each hold a recipe.
  const folders = [folder(SOUPS), folder(STEWS, SOUPS), folder(DESSERTS)];
  function recipe(id: RecipeId, parent?: RecipeFolderId): Recipe {
    return {
      id,
      title: id,
      versions: [],
      created_at: 0,
      updated_at: 0,
      ...(parent !== undefined && { parent_folder_id: parent }),
    };
  }
  const recipes = [recipe(PIE, SOUPS), recipe(BROTH, STEWS), recipe(CAKE, DESSERTS), recipe(TOP)];

  it("collapses the subfolders and recipes below a folder, and nothing outside it", () => {
    const result = collapseAllBelow(fullyExpandedBulkRecipeView(), SOUPS, folders, recipes);
    expect(collapsedFolderIds(result)).toEqual(new Set([STEWS]));
    expect(collapsedRecipeIds(result)).toEqual(new Set([PIE, BROTH]));
    expect(result.root_collapsed).toBe(false);
  });

  it("leaves the folder itself expanded", () => {
    const result = collapseAllBelow(fullyExpandedBulkRecipeView(), SOUPS, folders, recipes);
    expect(collapsedFolderIds(result).has(SOUPS)).toBe(false);
  });

  it("collapses every folder and recipe below the root, but not the root", () => {
    const result = collapseAllBelow(fullyExpandedBulkRecipeView(), undefined, folders, recipes);
    expect(collapsedFolderIds(result)).toEqual(new Set([SOUPS, STEWS, DESSERTS]));
    expect(collapsedRecipeIds(result)).toEqual(new Set([PIE, BROTH, CAKE, TOP]));
    expect(result.root_collapsed).toBe(false);
  });

  it("keeps what was already collapsed, without listing an id twice", () => {
    const start = toggleRecipeCollapsed(
      toggleFolderCollapsed(fullyExpandedBulkRecipeView(), DESSERTS),
      PIE,
    );
    const result = collapseAllBelow(start, SOUPS, folders, recipes);
    expect(result.collapsed_folder_ids.sort()).toEqual([DESSERTS, STEWS].sort());
    expect(result.collapsed_recipe_ids.sort()).toEqual([BROTH, PIE].sort());
  });

  it("does not mutate the view state it was given", () => {
    const start = fullyExpandedBulkRecipeView();
    collapseAllBelow(start, undefined, folders, recipes);
    expect(start).toEqual(fullyExpandedBulkRecipeView());
  });

  it("terminates when folders point at each other", () => {
    const loop = [folder(SOUPS, STEWS), folder(STEWS, SOUPS)];
    const result = collapseAllBelow(fullyExpandedBulkRecipeView(), SOUPS, loop, []);
    expect(collapsedFolderIds(result)).toEqual(new Set([STEWS, SOUPS]));
  });
});

describe("expandAllBelow", () => {
  const STEWS = fixedId(RecipeFolderId, "stews");
  const DESSERTS = fixedId(RecipeFolderId, "desserts");
  const BROTH = fixedId(RecipeId, "broth");
  const CAKE = fixedId(RecipeId, "cake");

  function folder(id: RecipeFolderId, parent?: RecipeFolderId): RecipeFolder {
    return {
      id,
      name: id,
      tags: [],
      sort_order: "alphabetical",
      ...(parent !== undefined && { parent_folder_id: parent }),
    };
  }
  function recipe(id: RecipeId, parent?: RecipeFolderId): Recipe {
    return {
      id,
      title: id,
      versions: [],
      created_at: 0,
      updated_at: 0,
      ...(parent !== undefined && { parent_folder_id: parent }),
    };
  }
  // Soups > Stews, and Desserts beside Soups; each holds a recipe.
  const folders = [folder(SOUPS), folder(STEWS, SOUPS), folder(DESSERTS)];
  const recipes = [recipe(PIE, SOUPS), recipe(BROTH, STEWS), recipe(CAKE, DESSERTS)];
  const allCollapsed = collapseAllBelow(fullyExpandedBulkRecipeView(), undefined, folders, recipes);

  it("expands the folder, its subfolders and its recipes, and nothing outside it", () => {
    const result = expandAllBelow(allCollapsed, SOUPS, folders, recipes);
    expect(collapsedFolderIds(result)).toEqual(new Set([DESSERTS]));
    expect(collapsedRecipeIds(result)).toEqual(new Set([CAKE]));
  });

  it("expands the folder it was pressed on, so pressing it on a collapsed folder shows something", () => {
    const start = toggleFolderCollapsed(fullyExpandedBulkRecipeView(), SOUPS);
    expect(collapsedFolderIds(expandAllBelow(start, SOUPS, folders, recipes)).has(SOUPS)).toBe(
      false,
    );
  });

  it("expands everything for the root, including the root itself", () => {
    const start = toggleRootCollapsed(allCollapsed);
    const result = expandAllBelow(start, undefined, folders, recipes);
    expect(result).toEqual(fullyExpandedBulkRecipeView());
  });

  it("leaves the root's own state alone when pressed on a folder", () => {
    const start = toggleRootCollapsed(allCollapsed);
    expect(expandAllBelow(start, SOUPS, folders, recipes).root_collapsed).toBe(true);
  });

  it("undoes collapseAllBelow", () => {
    const collapsed = collapseAllBelow(fullyExpandedBulkRecipeView(), SOUPS, folders, recipes);
    expect(expandAllBelow(collapsed, SOUPS, folders, recipes)).toEqual(
      fullyExpandedBulkRecipeView(),
    );
  });

  it("does not mutate the view state it was given", () => {
    const snapshot = structuredClone(allCollapsed);
    expandAllBelow(allCollapsed, undefined, folders, recipes);
    expect(allCollapsed).toEqual(snapshot);
  });
});

describe("expandCollapseAllAction", () => {
  const STEWS = fixedId(RecipeFolderId, "stews");
  const EMPTY = fixedId(RecipeFolderId, "empty");
  const BROTH = fixedId(RecipeId, "broth");

  const folder = (id: RecipeFolderId, parent?: RecipeFolderId): RecipeFolder => ({
    id,
    name: id,
    tags: [],
    sort_order: "alphabetical",
    ...(parent !== undefined && { parent_folder_id: parent }),
  });
  const recipe = (id: RecipeId, parent?: RecipeFolderId, versionCount = 0): Recipe => ({
    id,
    title: id,
    versions: Array.from({ length: versionCount }, (_, i) => ({
      id: fixedId(RecipeVersionId, `${id}-v${i}`),
      recipe_id: id,
      description: "",
      ingredients: [],
      sections: [],
      created_at: 0,
      created_by: "test",
    })),
    created_at: 0,
    updated_at: 0,
    ...(parent !== undefined && { parent_folder_id: parent }),
  });
  const folders = [folder(SOUPS), folder(STEWS, SOUPS), folder(EMPTY)];
  const recipes = [recipe(PIE, SOUPS, 0), recipe(BROTH, STEWS, 0)];

  it("is undefined when nothing below can be toggled", () => {
    const view = fullyExpandedBulkRecipeView();
    expect(expandCollapseAllAction(view, EMPTY, folders, recipes)).toBeUndefined();
    expect(expandCollapseAllAction(view, undefined, [], [])).toBeUndefined();
  });

  it("ignores recipes with no versions", () => {
    const view = fullyExpandedBulkRecipeView();
    expect(expandCollapseAllAction(view, STEWS, folders, recipes)).toBeUndefined();
  });

  it("offers collapse_all while a recipe with versions below is open, then expand_all once it is not", () => {
    const withVersions = [recipe(PIE, STEWS, 2)];
    const open = fullyExpandedBulkRecipeView();
    expect(expandCollapseAllAction(open, STEWS, folders, withVersions)).toBe("collapse_all");
    const closed = toggleRecipeCollapsed(open, PIE);
    expect(expandCollapseAllAction(closed, STEWS, folders, withVersions)).toBe("expand_all");
  });

  it("offers collapse_all while a subfolder below is open", () => {
    const view = fullyExpandedBulkRecipeView();
    expect(expandCollapseAllAction(view, SOUPS, folders, recipes)).toBe("collapse_all");
    expect(expandCollapseAllAction(view, undefined, folders, recipes)).toBe("collapse_all");
  });

  it("offers expand_all once every subfolder below is collapsed", () => {
    const view = collapseAllBelow(fullyExpandedBulkRecipeView(), SOUPS, folders, recipes);
    expect(expandCollapseAllAction(view, SOUPS, folders, recipes)).toBe("expand_all");
  });

  it("offers expand_all on a collapsed row even when the rows below are open", () => {
    const view = toggleFolderCollapsed(fullyExpandedBulkRecipeView(), SOUPS);
    expect(expandCollapseAllAction(view, SOUPS, folders, recipes)).toBe("expand_all");
    expect(
      expandCollapseAllAction(
        toggleRootCollapsed(fullyExpandedBulkRecipeView()),
        undefined,
        folders,
        recipes,
      ),
    ).toBe("expand_all");
  });

  it("flips after collapseAllBelow and back after expandAllBelow", () => {
    const start = fullyExpandedBulkRecipeView();
    const collapsed = collapseAllBelow(start, undefined, folders, recipes);
    expect(expandCollapseAllAction(collapsed, undefined, folders, recipes)).toBe("expand_all");
    const expanded = expandAllBelow(collapsed, undefined, folders, recipes);
    expect(expandCollapseAllAction(expanded, undefined, folders, recipes)).toBe("collapse_all");
  });
});

import {
  fixedId,
  IngredientId,
  type Recipe,
  type RecipeFolder,
  RecipeFolderId,
  RecipeId,
  RecipeIngredientId,
  type RecipeVersion,
  RecipeVersionId,
  SectionItemId,
  type Section,
} from "@recipe-book/shared";
import { describe, expect, it } from "vitest";
import {
  filterRecipes,
  isRecipeFilterActive,
  NO_RECIPE_FILTER,
  pruneFolderTree,
  type BulkRecipeFilter,
} from "../bulkRecipeFilter.ts";

const FLOUR = fixedId(IngredientId, "flour");
const EGG = fixedId(IngredientId, "egg");
const MILK = fixedId(IngredientId, "milk");

const SOUPS = fixedId(RecipeFolderId, "soups");
const STEWS = fixedId(RecipeFolderId, "stews");
const DESSERTS = fixedId(RecipeFolderId, "desserts");

function folder(id: RecipeFolderId, parent?: RecipeFolderId): RecipeFolder {
  return {
    id,
    name: id,
    tags: [],
    sort_order: "alphabetical",
    ...(parent !== undefined && { parent_folder_id: parent }),
  };
}

function version(
  id: string,
  description: string,
  ingredientIds: readonly IngredientId[],
  sections: Section[] = [],
): RecipeVersion {
  return {
    id: fixedId(RecipeVersionId, id),
    recipe_id: fixedId(RecipeId, "unused"),
    description,
    ingredients: ingredientIds.map((ingredient_id, index) => ({
      id: fixedId(RecipeIngredientId, `${id}-${index}`),
      ingredient_id,
    })),
    sections,
    created_at: 0,
  };
}

function recipe(
  id: string,
  title: string,
  versions: RecipeVersion[],
  extra: Partial<Recipe> = {},
): Recipe {
  return {
    id: fixedId(RecipeId, id),
    title,
    versions,
    created_at: 0,
    updated_at: 0,
    ...extra,
  };
}

const filter = (patch: Partial<BulkRecipeFilter>): BulkRecipeFilter => ({
  ...NO_RECIPE_FILTER,
  ingredient_ids: [],
  ...patch,
});

// Soups > Stews; Desserts beside them.
const folders = [folder(SOUPS), folder(STEWS, SOUPS), folder(DESSERTS)];
const crepes = recipe(
  "crepes",
  "Crêpes",
  [version("c1", "Thin and eggy", [FLOUR, EGG, MILK]), version("c2", "Vegan", [FLOUR])],
  { parent_folder_id: DESSERTS },
);
const stew = recipe("stew", "Beef Stew", [version("s1", "Slow cooker", [FLOUR])], {
  parent_folder_id: STEWS,
});
const toast = recipe("toast", "Eggs on Toast", [version("t1", "Quick", [EGG])]);
const draft = recipe("draft", "Draft Soup", [], { parent_folder_id: SOUPS });
const recipes = [crepes, stew, toast, draft];

describe("isRecipeFilterActive", () => {
  it("is off for no text and no ingredients, and for whitespace", () => {
    expect(isRecipeFilterActive(NO_RECIPE_FILTER)).toBe(false);
    expect(isRecipeFilterActive(filter({ text: "  " }))).toBe(false);
  });

  it("is on for text or for an ingredient", () => {
    expect(isRecipeFilterActive(filter({ text: "x" }))).toBe(true);
    expect(isRecipeFilterActive(filter({ ingredient_ids: [EGG] }))).toBe(true);
  });
});

describe("filterRecipes — no filter", () => {
  it("is inactive and lists nothing, so the page shows everything", () => {
    const result = filterRecipes(NO_RECIPE_FILTER, recipes, folders);
    expect(result.active).toBe(false);
    expect(result.recipe_ids.size).toBe(0);
  });
});

describe("filterRecipes — text", () => {
  const titles = (text: string) =>
    recipes.filter((r) => filterRecipes(filter({ text }), recipes, folders).recipe_ids.has(r.id));

  it("matches a recipe name without regard to case or accents", () => {
    expect(titles("CREPES")).toEqual([crepes]);
  });

  it("matches part of a word", () => {
    expect(titles("stew")).toEqual([stew]);
  });

  it("shows every version of a recipe whose name matches", () => {
    const result = filterRecipes(filter({ text: "crepes" }), recipes, folders);
    expect(result.version_ids).toEqual(new Set(crepes.versions.map((v) => v.id)));
  });

  it("matches a version comment, showing only the versions that match", () => {
    const result = filterRecipes(filter({ text: "vegan" }), recipes, folders);
    expect(result.recipe_ids).toEqual(new Set([crepes.id]));
    expect(result.version_ids).toEqual(new Set([crepes.versions[1]!.id]));
  });

  it("needs every word, which may come from the name and the comment", () => {
    expect(titles("crepes vegan")).toEqual([crepes]);
    expect(titles("crepes slow")).toEqual([]);
  });

  it("matches the subtitle", () => {
    const withSubtitle = recipe("sub", "Plain", [version("p1", "v", [])], {
      subtitle: "Grandma's way",
    });
    const result = filterRecipes(filter({ text: "grandma" }), [withSubtitle], []);
    expect(result.recipe_ids).toEqual(new Set([withSubtitle.id]));
  });

  it("shows a recipe with no versions when its name matches", () => {
    expect(titles("draft")).toEqual([draft]);
  });
});

describe("filterRecipes — ingredients", () => {
  const found = (ingredient_ids: IngredientId[], ingredient_mode: "any" | "all") => {
    const result = filterRecipes(filter({ ingredient_ids, ingredient_mode }), recipes, folders);
    return {
      recipes: recipes.filter((r) => result.recipe_ids.has(r.id)).map((r) => r.title),
      versions: recipes.flatMap((r) =>
        r.versions.filter((v) => result.version_ids.has(v.id)).map((v) => v.description),
      ),
    };
  };

  it("any: a version needs at least one of the ingredients", () => {
    expect(found([EGG, MILK], "any")).toEqual({
      recipes: ["Crêpes", "Eggs on Toast"],
      versions: ["Thin and eggy", "Quick"],
    });
  });

  it("all: a version needs every one of the ingredients", () => {
    expect(found([EGG, MILK], "all")).toEqual({
      recipes: ["Crêpes"],
      versions: ["Thin and eggy"],
    });
  });

  it("filters versions, not just recipes", () => {
    expect(found([FLOUR], "any").versions).toEqual(["Thin and eggy", "Vegan", "Slow cooker"]);
    expect(found([EGG], "any").versions).not.toContain("Vegan");
  });

  it("leaves out a recipe with no versions, which has no ingredients", () => {
    expect(found([FLOUR], "any").recipes).not.toContain("Draft Soup");
  });

  it("reads the ingredients in the sections, not just the top-level list", () => {
    const nested = recipe("nested", "Nested", [
      version(
        "n1",
        "v",
        [],
        [
          {
            kind: "section",
            id: fixedId(SectionItemId, "sec"),
            contents: [
              { kind: "ingredient", id: fixedId(SectionItemId, "i1"), ingredient_id: MILK },
              {
                kind: "instruction",
                id: fixedId(SectionItemId, "i2"),
                instruction: "stir",
                ingredient_ids: [EGG],
              },
            ],
          },
        ],
      ),
    ]);
    const result = filterRecipes(
      filter({ ingredient_ids: [MILK, EGG], ingredient_mode: "all" }),
      [nested],
      [],
    );
    expect(result.recipe_ids).toEqual(new Set([nested.id]));
  });

  it("combines with text: both must hold for a version", () => {
    const result = filterRecipes(
      filter({ text: "vegan", ingredient_ids: [EGG], ingredient_mode: "any" }),
      recipes,
      folders,
    );
    expect(result.recipe_ids.size).toBe(0);
  });
});

describe("filterRecipes — folders", () => {
  it("keeps every folder above a shown recipe, and no others", () => {
    const result = filterRecipes(filter({ text: "stew" }), recipes, folders);
    expect(result.folder_ids).toEqual(new Set([SOUPS, STEWS]));
  });

  it("keeps no folder for a top-level match", () => {
    const result = filterRecipes(filter({ text: "toast" }), recipes, folders);
    expect(result.folder_ids.size).toBe(0);
  });

  it("treats a recipe in a missing folder as top level", () => {
    const orphan = recipe("orphan", "Orphan", [version("o1", "v", [])], {
      parent_folder_id: fixedId(RecipeFolderId, "gone"),
    });
    const result = filterRecipes(filter({ text: "orphan" }), [orphan], folders);
    expect(result.recipe_ids).toEqual(new Set([orphan.id]));
    expect(result.folder_ids.size).toBe(0);
  });

  it("ends on a loop of parents", () => {
    const loop = [folder(SOUPS, STEWS), folder(STEWS, SOUPS)];
    const result = filterRecipes(filter({ text: "stew" }), recipes, loop);
    expect(result.folder_ids).toEqual(new Set([SOUPS, STEWS]));
  });
});

describe("pruneFolderTree", () => {
  const tree: RecipeFolder[] = [
    { ...folder(SOUPS), children: [{ ...folder(STEWS, SOUPS), children: [] }] },
    { ...folder(DESSERTS), children: [] },
  ];

  it("keeps the chosen folders and their chosen children", () => {
    const pruned = pruneFolderTree(tree, new Set([SOUPS, STEWS]));
    expect(pruned.map((f) => f.id)).toEqual([SOUPS]);
    expect(pruned[0]?.children?.map((f) => f.id)).toEqual([STEWS]);
  });

  it("drops a child whose parent is not kept, along with the parent", () => {
    expect(pruneFolderTree(tree, new Set([STEWS]))).toEqual([]);
  });

  it("does not change the tree it is given", () => {
    pruneFolderTree(tree, new Set([DESSERTS]));
    expect(tree[0]?.children).toHaveLength(1);
  });
});

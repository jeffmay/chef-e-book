import { beforeEach, describe, expect, it } from "vitest";
import * as Y from "yjs";
import { assertDefined, assertNotValidationError } from "../../assertions/index.ts";
import { fixedId, randomId } from "../../types/ids.ts";
import { IngredientId } from "../../types/kitchenware.ts";
import type { Measurement } from "../../types/measurement.ts";
import { RecipeId, RecipeVersionId, SectionItemId, isIngredientItem } from "../../types/recipe.ts";
import {
  DEFAULT_VERSION_DESCRIPTION,
  createRecipe,
  deleteRecipeVersions,
  getRecipe,
  saveRecipe,
} from "../recipeStore.ts";

let doc: Y.Doc;

beforeEach(() => {
  doc = new Y.Doc();
});

const TWO_CUPS = {
  value: { numerator: 2, denominator: 1 },
  unit: "cup",
} as const satisfies Measurement;

describe("createRecipe defaults", () => {
  it("uses the provided description for the first version", () => {
    const recipe = createRecipe(doc, { title: "Pancakes", description: "From the box" });
    expect(recipe.versions[0]?.description).toBe("From the box");
  });

  it("falls back to the default description when none is given", () => {
    const recipe = createRecipe(doc, { title: "Pancakes" });
    expect(recipe.versions[0]?.description).toBe(DEFAULT_VERSION_DESCRIPTION);
  });

  it("falls back to the default description when an empty description is given", () => {
    const recipe = createRecipe(doc, { title: "Pancakes", description: "" });
    expect(recipe.versions[0]?.description).toBe(DEFAULT_VERSION_DESCRIPTION);
  });

  it("persists the defaulted description to the stored recipe", () => {
    const recipe = createRecipe(doc, { title: "Pancakes" });
    const stored = getRecipe(doc, recipe.id);
    assertNotValidationError(stored);
    expect(stored.versions[0]?.description).toBe(DEFAULT_VERSION_DESCRIPTION);
  });
});

describe("createRecipe sections", () => {
  it("stores the given sections and the ingredients they use", () => {
    const recipe = createRecipe(doc, {
      title: "Bread",
      sections: [
        {
          kind: "section",
          id: fixedId(SectionItemId, "s-main"),
          contents: [
            {
              kind: "ingredient",
              id: fixedId(SectionItemId, "i-flour"),
              ingredient_id: fixedId(IngredientId, "flour"),
              customAmount: TWO_CUPS,
            },
          ],
        },
      ],
    });

    const loaded = getRecipe(doc, recipe.id);
    assertNotValidationError(loaded);
    expect(loaded.versions[0]?.sections).toMatchObject([
      { contents: [{ kind: "ingredient", customAmount: TWO_CUPS }] },
    ]);
    expect(loaded.versions[0]?.ingredients).toMatchObject([
      { ingredient_id: fixedId(IngredientId, "flour"), amount: TWO_CUPS },
    ]);
  });

  it("starts empty when no sections are given", () => {
    const recipe = createRecipe(doc, { title: "Bread" });
    expect(recipe.versions[0]?.sections).toEqual([]);
    expect(recipe.versions[0]?.ingredients).toEqual([]);
  });
});

describe("createRecipe time fields", () => {
  it("stores them on the first version", () => {
    const recipe = createRecipe(doc, {
      title: "Bread",
      estimated_time_seconds: 3600,
      seconds_per_ingredient: 90,
    });
    const stored = getRecipe(doc, recipe.id);
    assertNotValidationError(stored);
    expect(stored.versions[0]).toMatchObject({
      estimated_time_seconds: 3600,
      seconds_per_ingredient: 90,
    });
  });

  it("leaves them off when not given", () => {
    const recipe = createRecipe(doc, { title: "Bread" });
    expect(recipe.versions[0]).not.toHaveProperty("estimated_time_seconds");
    expect(recipe.versions[0]).not.toHaveProperty("seconds_per_ingredient");
  });
});

describe("ingredient item custom amounts", () => {
  it("round-trips customAmount on section ingredient items", () => {
    const recipe = createRecipe(doc, { title: "Pancakes", description: "v1" });
    saveRecipe(doc, recipe.id, {
      title: recipe.title,
      version: {
        id: randomId(RecipeVersionId),
        recipe_id: recipe.id,
        description: "With amounts",
        ingredients: [],
        sections: [
          {
            kind: "section",
            id: fixedId(SectionItemId, "s-main"),
            contents: [
              {
                kind: "ingredient",
                id: fixedId(SectionItemId, "i-flour"),
                ingredient_id: fixedId(IngredientId, "flour"),
                customAmount: TWO_CUPS,
              },
            ],
          },
        ],
        created_at: Date.now(),
      },
      create_new_version: false,
    });

    const loaded = getRecipe(doc, recipe.id);
    assertNotValidationError(loaded);
    const item = loaded.versions.at(-1)?.sections[0]?.contents[0];
    expect(item !== undefined && isIngredientItem(item) && item.customAmount).toEqual(TWO_CUPS);
  });
});

describe("instruction description", () => {
  it("round-trips", () => {
    const recipe = createRecipe(doc, { title: "Pancakes", description: "v1" });
    saveRecipe(doc, recipe.id, {
      title: recipe.title,
      version: {
        id: randomId(RecipeVersionId),
        recipe_id: recipe.id,
        description: "With steps",
        ingredients: [],
        sections: [
          {
            kind: "section",
            id: fixedId(SectionItemId, "s"),
            contents: [
              {
                kind: "instruction",
                id: fixedId(SectionItemId, "mix"),
                instruction: "Mix",
                description: "Until no lumps remain.",
              },
            ],
          },
        ],
        created_at: Date.now(),
      },
      create_new_version: true,
    });

    const loaded = getRecipe(doc, recipe.id);
    assertNotValidationError(loaded);
    expect(loaded.versions.at(-1)?.sections[0]?.contents[0]).toMatchObject({
      description: "Until no lumps remain.",
    });
  });
});

describe("recipe version time fields", () => {
  it("round-trips estimated_time_seconds and seconds_per_ingredient", () => {
    const recipe = createRecipe(doc, { title: "Pancakes", description: "v1" });
    saveRecipe(doc, recipe.id, {
      title: recipe.title,
      version: {
        id: randomId(RecipeVersionId),
        recipe_id: recipe.id,
        description: "Timed version",
        ingredients: [],
        sections: [],
        estimated_time_seconds: 1800,
        seconds_per_ingredient: 90,
        created_at: Date.now(),
      },
      create_new_version: true,
    });

    const loaded = getRecipe(doc, recipe.id);
    assertNotValidationError(loaded);
    const latest = loaded.versions.at(-1);
    assertDefined(latest);
    expect(latest.estimated_time_seconds).toBe(1800);
    expect(latest.seconds_per_ingredient).toBe(90);
  });

  it("leaves the fields undefined when never set", () => {
    const recipe = createRecipe(doc, { title: "Toast", description: "v1" });
    const loaded = getRecipe(doc, recipe.id);
    assertNotValidationError(loaded);
    const latest = loaded.versions.at(-1);
    assertDefined(latest);
    expect(latest.estimated_time_seconds).toBeUndefined();
    expect(latest.seconds_per_ingredient).toBeUndefined();
  });
});

describe("deleteRecipeVersions", () => {
  /** A recipe with versions v1..vN, newest last. */
  function recipeWithVersions(title: string, count: number) {
    const recipe = createRecipe(doc, { title, description: "v1" });
    for (let n = 2; n <= count; n += 1) {
      saveRecipe(doc, recipe.id, {
        title,
        version: {
          id: randomId(RecipeVersionId),
          recipe_id: recipe.id,
          description: `v${n}`,
          ingredients: [],
          sections: [],
          created_at: Date.now(),
        },
        create_new_version: true,
      });
    }
    const stored = getRecipe(doc, recipe.id);
    assertNotValidationError(stored);
    return stored;
  }

  function descriptions(recipeId: RecipeId): string[] {
    const stored = getRecipe(doc, recipeId);
    assertNotValidationError(stored);
    return stored.versions.map((v) => v.description);
  }

  it("removes just the named versions and keeps the others in order", () => {
    const recipe = recipeWithVersions("Pancakes", 3);
    const [first, second] = recipe.versions;
    assertDefined(first);
    assertDefined(second);

    const deleted = deleteRecipeVersions(doc, [{ recipe_id: recipe.id, version_id: second.id }]);

    expect(deleted).toBe(1);
    expect(descriptions(recipe.id)).toEqual(["v1", "v3"]);
  });

  it("deletes versions of several recipes in one transaction", () => {
    const a = recipeWithVersions("A", 2);
    const b = recipeWithVersions("B", 2);
    let transactions = 0;
    doc.on("afterTransaction", () => (transactions += 1));

    const deleted = deleteRecipeVersions(doc, [
      { recipe_id: a.id, version_id: a.versions[0]!.id },
      { recipe_id: b.id, version_id: b.versions[1]!.id },
    ]);

    expect(deleted).toBe(2);
    expect(transactions).toBe(1);
    expect(descriptions(a.id)).toEqual(["v2"]);
    expect(descriptions(b.id)).toEqual(["v1"]);
  });

  it("may leave a recipe with no versions, and keeps the recipe", () => {
    const recipe = recipeWithVersions("Pancakes", 2);
    deleteRecipeVersions(
      doc,
      recipe.versions.map((v) => ({ recipe_id: recipe.id, version_id: v.id })),
    );
    expect(descriptions(recipe.id)).toEqual([]);
    expect(getRecipe(doc, recipe.id)).toMatchObject({ title: "Pancakes" });
  });

  it("stamps updated_at on a recipe that lost a version, and only on that recipe", () => {
    const changed = recipeWithVersions("Changed", 2);
    const untouched = recipeWithVersions("Untouched", 2);

    deleteRecipeVersions(doc, [{ recipe_id: changed.id, version_id: changed.versions[0]!.id }], 42);

    expect(getRecipe(doc, changed.id)).toMatchObject({ updated_at: 42 });
    expect(getRecipe(doc, untouched.id)).toMatchObject({ updated_at: untouched.updated_at });
  });

  it("keeps everything else about the recipe", () => {
    const recipe = recipeWithVersions("Pancakes", 2);
    deleteRecipeVersions(doc, [{ recipe_id: recipe.id, version_id: recipe.versions[0]!.id }]);
    expect(getRecipe(doc, recipe.id)).toMatchObject({
      id: recipe.id,
      title: "Pancakes",
      created_at: recipe.created_at,
    });
  });

  it("skips unknown recipes and versions without writing anything", () => {
    const recipe = recipeWithVersions("Pancakes", 2);
    let transactionsWithChanges = 0;
    doc.on("afterTransaction", (tx) => {
      if (tx.changed.size > 0) transactionsWithChanges += 1;
    });

    const deleted = deleteRecipeVersions(doc, [
      { recipe_id: fixedId(RecipeId, "ghost"), version_id: fixedId(RecipeVersionId, "ghost") },
      { recipe_id: recipe.id, version_id: fixedId(RecipeVersionId, "ghost") },
    ]);

    expect(deleted).toBe(0);
    expect(transactionsWithChanges).toBe(0);
    expect(descriptions(recipe.id)).toEqual(["v1", "v2"]);
  });
});

describe("saveRecipe in place", () => {
  const olderId = fixedId(RecipeVersionId, "older");
  const newerId = fixedId(RecipeVersionId, "newer");

  /** A recipe with an older and a newer version, after the one `createRecipe` made. */
  function setup() {
    const recipe = createRecipe(doc, { title: "Pancakes" });
    const initial = recipe.versions[0];
    assertDefined(initial);
    const older = { ...initial, id: olderId, description: "Older", created_at: 1000 };
    const newer = { ...initial, id: newerId, description: "Newer", created_at: 2000 };
    deleteRecipeVersions(doc, [{ recipe_id: recipe.id, version_id: initial.id }]);
    for (const version of [older, newer]) {
      saveRecipe(doc, recipe.id, { title: recipe.title, version, create_new_version: false });
    }
    return { recipeId: recipe.id, older, newer };
  }

  function versions(recipeId: RecipeId) {
    const stored = getRecipe(doc, recipeId);
    assertNotValidationError(stored);
    return stored.versions;
  }

  it("replaces the version with the same id and no other", () => {
    const { recipeId, older, newer } = setup();
    const before = versions(recipeId);
    saveRecipe(doc, recipeId, {
      title: "Pancakes",
      version: { ...older, description: "Edited" },
      create_new_version: false,
    });

    expect(versions(recipeId)).toEqual([{ ...before[0], description: "Edited" }, before[1]]);
    expect(versions(recipeId)[1]?.id).toBe(newer.id);
  });

  it("puts a version that is no longer stored back in date order", () => {
    const { recipeId, older } = setup();
    deleteRecipeVersions(doc, [{ recipe_id: recipeId, version_id: older.id }]);
    saveRecipe(doc, recipeId, { title: "Pancakes", version: older, create_new_version: false });

    expect(versions(recipeId).map((v) => v.description)).toEqual(["Older", "Newer"]);
  });
});

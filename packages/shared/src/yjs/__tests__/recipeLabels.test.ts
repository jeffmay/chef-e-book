import * as Y from "yjs";
import { describe, expect, it } from "vitest";
import { buildRecipeExport } from "../../export/buildExport.ts";
import { emptySource, recipe, version } from "../../export/__tests__/fixtures.ts";
import { makeBundle, makeOptions } from "../../import/__tests__/importFixtures.ts";
import { planImport } from "../../import/importPlan.ts";
import { fixedId } from "../../types/ids.ts";
import { RecipeId } from "../../types/recipe.ts";
import { makeRecipeLabel, RecipeLabelId } from "../../types/recipeLabel.ts";
import { isInvalid } from "../validation.ts";
import {
  copyRecipe,
  createRecipe,
  getRecipe,
  mergeRecipes,
  removeLabelFromAllRecipes,
  replaceLabelInAllRecipes,
  saveRecipe,
} from "../recipeStore.ts";

const CUISINE = fixedId(RecipeLabelId, "cuisine-cn");
const DINNER = fixedId(RecipeLabelId, "cat-dinner");
const LUNCH = fixedId(RecipeLabelId, "cat-lunch");
const GONE = fixedId(RecipeLabelId, "gone");

const recipeLabel = (id: RecipeLabelId, name: string) => {
  const [key = "", value = ""] = name.split(":");
  return makeRecipeLabel(id, key, value);
};

function readRecipe(doc: Y.Doc, id: RecipeId) {
  const found = getRecipe(doc, id);
  if (isInvalid(found)) throw found;
  return found;
}

describe("recipe labels in the recipe store", () => {
  it("stores the labels a recipe is created with, without duplicates", () => {
    const doc = new Y.Doc();
    const created = createRecipe(doc, { title: "Soup", labels: [DINNER, LUNCH, DINNER] });
    expect(readRecipe(doc, created.id).labels).toEqual([DINNER, LUNCH]);
  });

  it("writes no labels field for a recipe without labels", () => {
    const doc = new Y.Doc();
    const created = createRecipe(doc, { title: "Soup", labels: [] });
    expect(readRecipe(doc, created.id).labels).toBeUndefined();
  });

  it("keeps the labels when a save does not mention them, and clears them for an empty list", () => {
    const doc = new Y.Doc();
    const created = createRecipe(doc, { title: "Soup", labels: [DINNER] });
    const input = { title: "Soup 2", version: created.versions[0]!, create_new_version: false };
    saveRecipe(doc, created.id, input);
    expect(readRecipe(doc, created.id).labels).toEqual([DINNER]);

    saveRecipe(doc, created.id, { ...input, labels: [LUNCH, CUISINE] });
    expect(readRecipe(doc, created.id).labels).toEqual([LUNCH, CUISINE]);

    saveRecipe(doc, created.id, { ...input, labels: [] });
    expect(readRecipe(doc, created.id).labels).toBeUndefined();
  });

  it("copies labels onto a copied recipe and unions them on a merge", () => {
    const doc = new Y.Doc();
    const a = createRecipe(doc, { title: "A", labels: [DINNER] });
    const b = createRecipe(doc, { title: "B", labels: [DINNER, LUNCH] });
    expect(readRecipe(doc, copyRecipe(doc, a.id, "A copy", undefined).id).labels).toEqual([DINNER]);
    const merged = mergeRecipes(doc, [a.id, b.id], "AB");
    expect(readRecipe(doc, merged.id).labels).toEqual([DINNER, LUNCH]);
  });

  it("takes a deleted label off every recipe that carries it", () => {
    const doc = new Y.Doc();
    const a = createRecipe(doc, { title: "A", labels: [DINNER, LUNCH] });
    const b = createRecipe(doc, { title: "B", labels: [LUNCH] });
    const c = createRecipe(doc, { title: "C" });
    removeLabelFromAllRecipes(doc, LUNCH);
    expect(readRecipe(doc, a.id).labels).toEqual([DINNER]);
    expect(readRecipe(doc, b.id).labels).toBeUndefined();
    expect(readRecipe(doc, c.id).labels).toBeUndefined();
  });

  it("replaces merged labels with the new one, once", () => {
    const doc = new Y.Doc();
    const merged = fixedId(RecipeLabelId, "merged");
    const a = createRecipe(doc, { title: "A", labels: [DINNER, LUNCH] });
    const b = createRecipe(doc, { title: "B", labels: [CUISINE] });
    replaceLabelInAllRecipes(doc, [DINNER, LUNCH], merged);
    expect(readRecipe(doc, a.id).labels).toEqual([merged]);
    expect(readRecipe(doc, b.id).labels).toEqual([CUISINE]);
  });
});

describe("recipe labels in export", () => {
  const id = fixedId(RecipeId, "r1");
  const withLabels = (labels: RecipeLabelId[]) => ({
    ...recipe("r1", "Soup", [version("v1", id, [])]),
    labels,
  });
  const info = { exported_at: 5 };

  it("includes the labels a recipe carries, with the recipe pointing at them", () => {
    const source = {
      ...emptySource(),
      recipe_labels: [recipeLabel(DINNER, "category:dinner"), recipeLabel(LUNCH, "category:lunch")],
      recipes: [withLabels([DINNER])],
    };
    const out = buildRecipeExport(source, [id], info);
    expect(out.recipe_labels.map((l) => l.id)).toEqual([DINNER]);
    expect(out.labels).toEqual([]);
    expect(out.recipes[0]?.labels).toEqual([DINNER]);
    expect(out.missing_references).toEqual([]);
  });

  it("drops a label that names nothing and records it once", () => {
    const source = {
      ...emptySource(),
      recipe_labels: [recipeLabel(DINNER, "category:dinner")],
      recipes: [withLabels([DINNER, GONE])],
    };
    const out = buildRecipeExport(source, [id], info);
    expect(out.recipes[0]?.labels).toEqual([DINNER]);
    expect(out.missing_references).toEqual([
      { kind: "recipe_label", id: GONE, referenced_by: { kind: "recipe", id } },
    ]);
  });

  it("writes no labels field when a recipe has none", () => {
    const source = { ...emptySource(), recipes: [recipe("r1", "Soup", [version("v1", id, [])])] };
    expect(buildRecipeExport(source, [id], info).recipes[0]).not.toHaveProperty("labels");
  });
});

describe("recipe labels in import", () => {
  const id = fixedId(RecipeId, "r1");
  const incoming = { ...recipe("r1", "Soup", [version("v1", id, [])]), labels: [DINNER, LUNCH] };

  it("creates the labels and points the new recipe at them", () => {
    const plan = planImport(
      emptySource(),
      makeBundle({
        recipe_labels: [
          recipeLabel(DINNER, "category:dinner"),
          recipeLabel(LUNCH, "category:lunch"),
        ],
        recipes: [incoming],
      }),
      makeOptions(),
    );
    expect(plan.labels_to_create).toEqual([]);
    expect(plan.recipe_labels_to_create.map((l) => l.name)).toEqual([
      "category:dinner",
      "category:lunch",
    ]);
    expect(plan.recipes_to_create[0]?.labels).toEqual([DINNER, LUNCH]);
  });

  it("maps onto the book's same-named label, whatever its id", () => {
    const local = recipeLabel(fixedId(RecipeLabelId, "local"), "Category:Dinner");
    const plan = planImport(
      { ...emptySource(), recipe_labels: [local] },
      makeBundle({
        recipe_labels: [
          recipeLabel(DINNER, "category:dinner"),
          recipeLabel(LUNCH, "category:lunch"),
        ],
        recipes: [incoming],
      }),
      makeOptions(),
    );
    expect(plan.recipe_labels_to_create.map((l) => l.name)).toEqual(["category:lunch"]);
    expect(plan.recipes_to_create[0]?.labels).toEqual([local.id, LUNCH]);
  });
});

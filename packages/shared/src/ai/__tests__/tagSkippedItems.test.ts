import { describe, expect, it } from "vitest";
import type { ExportSource } from "../../export/buildExport.ts";
import { makeBundle, makeOptions } from "../../import/__tests__/importFixtures.ts";
import { planImport } from "../../import/importPlan.ts";
import { fixedId } from "../../types/ids.ts";
import { type Ingredient, IngredientId, KitchenwareLabelId } from "../../types/kitchenware.ts";
import {
  type Recipe,
  RecipeId,
  RecipeVersionId,
  type SectionItem,
  SectionItemId,
} from "../../types/recipe.ts";
import { AI_SKIPPED_LABEL_NAME, AI_SKIPPED_NOTE, tagSkippedItems } from "../tagSkippedItems.ts";

const id = (name: string) => fixedId(IngredientId, name);
const itemId = (name: string) => fixedId(SectionItemId, name);

function ingredient(key: string, name: string): Ingredient {
  return {
    kind: "ingredient",
    id: id(key),
    name,
    default_measurement_value: { value: { numerator: 1, denominator: 1 }, unit: "cup" },
    labels: new Set(),
  };
}

function book(...ingredients: Ingredient[]): ExportSource {
  return {
    ingredients,
    containers: [],
    labels: [],
    recipe_labels: [],
    recipe_folders: [],
    recipes: [],
  };
}

const text = (name: string, notes?: string[]): SectionItem => ({
  kind: "text_block",
  id: itemId(name),
  text: `${name}.`,
  ...(notes && { notes }),
});

function recipe(contents: SectionItem[]): Recipe {
  const recipeId = fixedId(RecipeId, "soup");
  return {
    id: recipeId,
    title: "Soup",
    versions: [
      {
        id: fixedId(RecipeVersionId, "v1"),
        recipe_id: recipeId,
        description: "v1",
        ingredients: [],
        sections: [{ kind: "section", id: itemId("method"), contents }],
        created_at: 1,
      },
    ],
    created_at: 1,
    updated_at: 1,
  };
}

const none = { ingredients: [], blocks: [] };

describe("tagSkippedItems", () => {
  it("changes nothing when nothing was skipped", () => {
    const bundle = makeBundle({ ingredients: [ingredient("salt", "Salt")] });

    const result = tagSkippedItems(bundle, bundle, book(), none, { overwrite: false });

    expect(result.rows).toEqual([]);
    expect(result.bundle).toEqual(bundle);
  });

  it("labels a skipped ingredient, which the import then creates", () => {
    const bundle = makeBundle({
      ingredients: [ingredient("salt", "Salt"), ingredient("kelp", "Kelp")],
    });

    const result = tagSkippedItems(
      bundle,
      bundle,
      book(),
      { ...none, ingredients: [id("salt"), id("salt")] },
      { overwrite: false },
    );

    expect(result.rows).toEqual([
      { kind: "ingredient", id: id("salt"), name: "Salt", tagged: true },
    ]);
    const label = result.bundle.labels[0];
    expect(label?.name).toBe(AI_SKIPPED_LABEL_NAME);
    expect([...(result.bundle.ingredients[0]?.labels ?? [])]).toEqual([label?.id]);
    expect(result.bundle.ingredients[1]?.labels.size).toBe(0);
    const plan = planImport(book(), result.bundle, makeOptions());
    expect(plan.rows.filter((r) => r.entity === "label")).toMatchObject([{ action: "create" }]);
  });

  it("reuses a label of that name that the file already has", () => {
    const labelId = fixedId(KitchenwareLabelId, "skip");
    const bundle = makeBundle({
      ingredients: [ingredient("salt", "Salt")],
      labels: [
        {
          label_type: "kitchenware",
          id: labelId,
          name: "AI-Skipped",
          kinds: new Set(["ingredient"]),
        },
      ],
    });

    const result = tagSkippedItems(
      bundle,
      bundle,
      book(),
      { ...none, ingredients: [id("salt")] },
      { overwrite: false },
    );

    expect(result.bundle.labels).toHaveLength(1);
    expect([...(result.bundle.ingredients[0]?.labels ?? [])]).toEqual([labelId]);
  });

  it("leaves an ingredient the book has alone, unless overwriting", () => {
    const bundle = makeBundle({ ingredients: [ingredient("filesalt", "Salt")] });
    const mine = book(ingredient("salt", "Salt"));
    const skipped = { ...none, ingredients: [id("salt")] };

    const kept = tagSkippedItems(bundle, bundle, mine, skipped, { overwrite: false });
    expect(kept.rows).toMatchObject([{ name: "Salt", tagged: false }]);
    expect(kept.bundle.labels).toEqual([]);

    const replaced = tagSkippedItems(bundle, bundle, mine, skipped, { overwrite: true });
    expect(replaced.rows).toMatchObject([{ tagged: true }]);
    expect(replaced.bundle.ingredients[0]?.labels.size).toBe(1);
  });

  it("lists no row for a skipped ingredient the suggestions merged away", () => {
    const original = makeBundle({
      ingredients: [ingredient("parsley", "Parsley"), ingredient("garnish", "Parsley for garnish")],
    });
    const merged = makeBundle({ ingredients: [ingredient("parsley", "Parsley")] });

    const result = tagSkippedItems(
      merged,
      original,
      book(),
      { ...none, ingredients: [id("garnish")] },
      { overwrite: false },
    );

    expect(result.rows).toEqual([]);
    expect(result.bundle.labels).toEqual([]);
  });

  it("notes a skipped block of text, keeping its other notes", () => {
    const nested = {
      kind: "section",
      id: itemId("sauce"),
      contents: [text("Simmer", ["gently"])],
    } as const satisfies SectionItem;
    const bundle = makeBundle({ recipes: [recipe([text("Boil"), nested])] });
    const skipped = {
      ...none,
      blocks: [{ recipe_id: fixedId(RecipeId, "soup"), block_id: itemId("Simmer") }],
    };

    const result = tagSkippedItems(bundle, bundle, book(), skipped, { overwrite: false });

    expect(result.rows).toEqual([
      {
        kind: "block",
        id: itemId("Simmer"),
        recipe_id: fixedId(RecipeId, "soup"),
        recipe_title: "Soup",
        text: "Simmer.",
      },
    ]);
    expect(result.bundle.recipes[0]?.versions[0]?.sections[0]?.contents).toMatchObject([
      { text: "Boil." },
      { contents: [{ notes: ["gently", AI_SKIPPED_NOTE] }] },
    ]);
    expect(result.bundle.recipes[0]?.versions[0]?.sections[0]?.contents[0]).not.toHaveProperty(
      "notes",
    );
  });

  it("lists a recipe whose containers were not inferred, and marks nothing", () => {
    const bundle = makeBundle({
      recipes: [
        recipe([{ kind: "text_block", id: fixedId(SectionItemId, "boil"), text: "Boil." }]),
      ],
    });

    const result = tagSkippedItems(
      bundle,
      bundle,
      book(),
      { ...none, containers: [bundle.recipes[0]?.id ?? ""] },
      { overwrite: false },
    );

    expect(result.rows).toEqual([
      {
        kind: "containers",
        id: bundle.recipes[0]?.id,
        recipe_id: bundle.recipes[0]?.id,
        recipe_title: bundle.recipes[0]?.title,
      },
    ]);
    expect(result.bundle.recipes).toEqual(bundle.recipes);
  });
});

import { describe, expect, it } from "vitest";
import { ingredient } from "../../export/__tests__/fixtures.ts";
import { parseRecipeBookExport, serializeRecipeBookExport } from "../../export/recipeBookExport.ts";
import { collectIngredientItems } from "../../types/sections.ts";
import { assembleRecipeExport } from "../assembleRecipeExport.ts";
import type { RecipeCandidate } from "../recipeCandidate.ts";

const NOW = Date.UTC(2026, 10, 24);

const soup = {
  title: "Tomato Soup",
  source_url: "https://example.com/soup",
  description: "Warm &amp; simple.",
  ingredient_lines: [
    { raw: "2 cups tomatoes", quantity: 2, unit: "cup", name: "tomatoes" },
    { raw: "1 teaspoon salt", quantity: 1, unit: "teaspoon", name: "salt" },
  ],
  steps: ["Simmer.", "Blend."],
  labels: [
    { key: "category", value: "Soup" },
    { key: "category", value: "Dinner" },
    { key: "cuisine", value: "American" },
  ],
  total_seconds: 1800,
  published_at: Date.UTC(2020, 0, 2),
  notes: ["Author: Pat"],
} as const satisfies RecipeCandidate;

const salad = {
  title: "Tomato Salad",
  ingredient_lines: [{ raw: "1 tomato", quantity: 1, unit: "", name: "Tomato" }],
  steps: [],
  labels: [{ key: "category", value: "soup" }],
} as const satisfies RecipeCandidate;

const options = { source_label: "Test Source", folder_name: "test folder", now: NOW } as const;

describe("assembleRecipeExport", () => {
  it("builds a recipe with one version, sections, labels and a folder", () => {
    const { export: out, report } = assembleRecipeExport([soup], options);
    expect(out.recipe_folders).toHaveLength(1);
    const [recipe] = out.recipes;
    expect(recipe?.parent_folder_id).toBe(out.recipe_folders[0]?.id);
    expect(recipe?.created_at).toBe(Date.UTC(2020, 0, 2));
    expect(recipe?.source_url).toBe("https://example.com/soup");
    expect(recipe?.versions).toHaveLength(1);
    const version = recipe?.versions[0];
    expect(version?.description).toBe("Imported from Test Source");
    expect(version?.estimated_time_seconds).toBe(1800);
    expect(version?.sections.map((s) => s.header)).toEqual([
      undefined,
      "Ingredients",
      "Directions",
    ]);
    expect(version?.ingredients.map((i) => i.ingredient_id)).toEqual(
      collectIngredientItems(version?.sections ?? []).map((i) => i.ingredient_id),
    );
    expect(recipe?.labels).toHaveLength(3);
    expect(out.recipe_labels.map((l) => l.name)).toEqual([
      "category:dinner",
      "category:soup",
      "cuisine:american",
    ]);
    expect(report).toMatchObject({
      recipes: 1,
      ingredients: 2,
      ingredient_lines: 2,
      labels: 3,
      labels_by_key: { category: 2, cuisine: 1 },
      warnings: [],
    });
  });

  it("shares ingredients and labels between recipes", () => {
    const { export: out } = assembleRecipeExport([soup, salad], options);
    expect(out.recipes).toHaveLength(2);
    // "tomatoes" and "Tomato" are one ingredient, named as first seen.
    expect(out.ingredients.map((i) => i.name)).toEqual(["salt", "tomatoes"]);
    const soupLabels = out.recipes.find((r) => r.title === "Tomato Soup")?.labels;
    const saladLabels = out.recipes.find((r) => r.title === "Tomato Salad")?.labels;
    expect(soupLabels?.filter((id) => saladLabels?.includes(id))).toHaveLength(1);
  });

  it("is the same on every run, and survives the file format", () => {
    const first = serializeRecipeBookExport(assembleRecipeExport([soup, salad], options).export);
    const second = serializeRecipeBookExport(assembleRecipeExport([soup, salad], options).export);
    expect(second).toBe(first);
    expect(parseRecipeBookExport(first).ok).toBe(true);
  });

  it("puts recipes in no folder when none is named", () => {
    const { export: out } = assembleRecipeExport([salad], { source_label: "x", now: NOW });
    expect(out.recipe_folders).toEqual([]);
    expect(out.recipes[0]).not.toHaveProperty("parent_folder_id");
    expect(out.recipes[0]?.created_at).toBe(NOW);
  });

  it("skips a duplicate and a candidate with no title, and says so", () => {
    const { export: out, report } = assembleRecipeExport(
      [soup, { ...soup, title: "Same URL" }, { ...salad, title: "" }],
      options,
    );
    expect(out.recipes.map((r) => r.title)).toEqual(["Tomato Soup"]);
    expect(report.warnings).toHaveLength(2);
  });

  it("keeps a recipe whose address is not a URL, without the address", () => {
    const { export: out, report } = assembleRecipeExport(
      [{ ...soup, source_url: "not a url" }],
      options,
    );
    expect(out.recipes).toHaveLength(1);
    expect(out.recipes[0]).not.toHaveProperty("source_url");
    expect(report.warnings).toEqual([
      '"Tomato Soup": left out a source address that is not a URL.',
    ]);
  });

  it("reuses the book's ingredient ids when given what the book has", () => {
    const tomatoes = ingredient("tomatoes", "Tomatoes");
    const { export: out } = assembleRecipeExport([soup], {
      ...options,
      existing: { ingredients: [tomatoes] },
    });
    expect(out.ingredients.find((i) => i.name === "Tomatoes")?.id).toBe(tomatoes.id);
    expect(out.recipes[0]?.versions[0]?.ingredients[0]?.ingredient_id).toBe(tomatoes.id);
  });

  it("reports ingredient lines the normalizer was unsure of, with their recipe", () => {
    const { report } = assembleRecipeExport(
      [{ ...salad, ingredient_lines: [{ raw: "salt to taste" }] }],
      options,
    );
    expect(report.needs_review).toEqual([
      { recipe: "Tomato Salad", raw: "salt to taste", reason: "name taken from the raw line" },
    ]);
  });
});

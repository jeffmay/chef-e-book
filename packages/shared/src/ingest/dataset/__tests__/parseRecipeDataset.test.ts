import { readFileSync } from "node:fs";
import * as Y from "yjs";
import { describe, expect, it } from "vitest";
import {
  parseRecipeBookExport,
  serializeRecipeBookExport,
} from "../../../export/recipeBookExport.ts";
import { importBundle } from "../../../import/applyImport.ts";
import { makeOptions } from "../../../import/__tests__/importFixtures.ts";
import { getIngredients } from "../../../yjs/ingredientStore.ts";
import { getLabels } from "../../../yjs/labelStore.ts";
import { getRecipes } from "../../../yjs/recipeStore.ts";
import { parseRecipeDataset } from "../parseRecipeDataset.ts";

const NOW = Date.UTC(2026, 10, 24);
const options = {
  source_label: "sample dataset",
  folder_name: "recipes sample",
  now: NOW,
} as const;

const HEADER =
  "name,recipe_url,ingredients_parsed,recipe_instructions,cuisine,country,diet_types,description,total_time,recipe_category,date_published,author,recipe_yield,source";

const q = (value: string) => `"${value.replaceAll('"', '""')}"`;

function row(parts: {
  name: string;
  url: string;
  ingredients?: string;
  steps?: string;
  cuisine?: string;
  country?: string;
  diet?: string;
  description?: string;
  total?: string;
  category?: string;
  published?: string;
}): string {
  return [
    q(parts.name),
    q(parts.url),
    q(parts.ingredients ?? "[]"),
    q(parts.steps ?? "[]"),
    parts.cuisine === undefined ? "\\N" : q(parts.cuisine),
    parts.country === undefined ? "\\N" : q(parts.country),
    parts.diet === undefined ? '""' : q(parts.diet),
    q(parts.description ?? ""),
    q(parts.total ?? "PT0M"),
    q(parts.category ?? ""),
    q(parts.published ?? "2020-06-18T23:13:22-04:00"),
    q("Pat"),
    q("4, 4 servings"),
    q("allrecipes.com"),
  ].join(",");
}

const GINGER = JSON.stringify([
  { raw: "8 ounces ginger", quantity: 8, unit: "ounce", ingredient: "ginger", metric_unit: "g" },
  {
    raw: "0.33333334326744 cup white sugar",
    quantity: 0.33333334326744,
    unit: "cup",
    ingredient: "white sugar",
    metric_unit: "ml",
  },
  { raw: "4 eggs", quantity: 4, unit: "egg", ingredient: "", metric_unit: "count" },
  { raw: "salt", quantity: null, unit: null, ingredient: "salt", metric_unit: null },
]);

const csv = [
  HEADER,
  row({
    name: "Pickled Ginger",
    url: "https://example.com/ginger",
    ingredients: GINGER,
    // A multi-line cell, with entities.
    steps: JSON.stringify(["Slice.\nThen salt it.", "Don&#39;t rush."]),
    cuisine: "Japanese",
    country: "Japan",
    diet: "vegetarian, non-veg",
    description: "Palate cleanser, &#34;gari&#34;.",
    total: "PT45M",
    category: "Condiment, Side Dish",
  }),
  row({
    name: "Plain Eggs",
    url: "https://example.com/eggs",
    ingredients: GINGER,
    category: "Condiment",
  }),
].join("\n");

describe("parseRecipeDataset (inline CSV)", () => {
  const { export: out, report } = parseRecipeDataset(csv, options);

  it("reads every row into one recipe in one flat folder", () => {
    expect(report.warnings).toEqual([]);
    expect(out.recipe_folders.map((f) => f.name)).toEqual(["recipes sample"]);
    expect(out.recipes.map((r) => r.title)).toEqual(["Pickled Ginger", "Plain Eggs"]);
    for (const recipe of out.recipes) {
      expect(recipe.parent_folder_id).toBe(out.recipe_folders[0]?.id);
    }
  });

  it("makes key:value labels, several per key, and shares them", () => {
    expect(out.labels.map((l) => l.name)).toEqual([
      "category:condiment",
      "category:side dish",
      "country:japan",
      "cuisine:japanese",
      "diet_type:non-veg",
      "diet_type:vegetarian",
    ]);
    const ginger = out.recipes.find((r) => r.title === "Pickled Ginger");
    const eggs = out.recipes.find((r) => r.title === "Plain Eggs");
    expect(ginger?.labels).toHaveLength(6);
    expect(eggs?.labels).toHaveLength(1);
    expect(ginger?.labels).toContain(eggs?.labels?.[0]);
    expect(report.labels_by_key).toEqual({ category: 2, country: 1, cuisine: 1, diet_type: 2 });
  });

  it("converts amounts exactly and shares ingredients across recipes", () => {
    expect(out.ingredients.map((i) => i.name)).toEqual(["egg", "ginger", "salt", "white sugar"]);
    const sugar = out.ingredients.find((i) => i.name === "white sugar");
    expect(sugar?.default_measurement_value).toEqual({
      value: { numerator: 1, denominator: 3 },
      unit: "cup",
    });
    expect(out.ingredients.find((i) => i.name === "ginger")?.default_measurement_value.unit).toBe(
      "oz",
    );
    expect(report.ingredients).toBe(4);
    expect(report.ingredient_lines).toBe(8);
    expect(report.needs_review.map((r) => r.raw)).toEqual(["4 eggs", "4 eggs"]);
  });

  it("decodes text, keeps steps whole, and records the facts", () => {
    const ginger = out.recipes.find((r) => r.title === "Pickled Ginger");
    const version = ginger?.versions[0];
    expect(version?.estimated_time_seconds).toBe(2700);
    expect(version?.created_at).toBe(Date.parse("2020-06-18T23:13:22-04:00"));
    const [intro, , directions] = version?.sections ?? [];
    expect(intro?.contents[0]).toMatchObject({
      text: 'Palate cleanser, "gari".',
      notes: ["Author: Pat", "Yield: 4, 4 servings", "Source: allrecipes.com"],
    });
    expect(directions?.contents.map((c) => (c.kind === "text_block" ? c.text : ""))).toEqual([
      "Slice.\nThen salt it.",
      "Don't rush.",
    ]);
  });

  it("treats a recipe without time as having no estimate", () => {
    const eggs = out.recipes.find((r) => r.title === "Plain Eggs");
    expect(eggs?.versions[0]).not.toHaveProperty("estimated_time_seconds");
  });

  it("is identical on every run", () => {
    expect(serializeRecipeBookExport(parseRecipeDataset(csv, options).export)).toBe(
      serializeRecipeBookExport(out),
    );
  });

  it("skips a row it cannot read and still reads the rest", () => {
    const broken = [
      HEADER,
      row({ name: "Bad", url: "u", ingredients: "not json" }),
      row({ name: "Good", url: "https://example.com/good" }),
    ].join("\n");
    const result = parseRecipeDataset(broken, options);
    expect(result.export.recipes.map((r) => r.title)).toEqual(["Good"]);
    expect(result.report.warnings).toHaveLength(1);
    expect(result.report.warnings[0]).toContain("CSV row 2");
  });

  it("reads a file with no rows", () => {
    const result = parseRecipeDataset(HEADER, options);
    expect(result.export.recipes).toEqual([]);
  });
});

describe("parseRecipeDataset (the sample dataset)", () => {
  const text = readFileSync(
    new URL("../../../../../../datasets/recipes_sample_20261124.csv", import.meta.url),
    "utf8",
  );
  const { export: out, report } = parseRecipeDataset(text, options);

  it("reads all 50 recipes without a warning, into a valid export file", () => {
    expect(report.warnings).toEqual([]);
    expect(out.recipes).toHaveLength(50);
    const parsed = parseRecipeBookExport(serializeRecipeBookExport(out));
    expect(parsed.ok).toBe(true);
  });

  it("uses only labels with a key", () => {
    expect(Object.keys(report.labels_by_key).sort()).toEqual([
      "category",
      "country",
      "cuisine",
      "diet_type",
    ]);
  });

  it("imports into an empty book, and a second import writes nothing", () => {
    const parsed = parseRecipeBookExport(serializeRecipeBookExport(out));
    if (!parsed.ok) throw new Error(parsed.error);
    const doc = new Y.Doc();
    const plan = importBundle(doc, parsed.value, makeOptions());
    expect(plan.warnings).toEqual([]);
    expect(getRecipes(doc)).toHaveLength(50);
    expect(getIngredients(doc)).toHaveLength(out.ingredients.length);
    const labels = getLabels(doc);
    expect(labels).toHaveLength(out.labels.length);
    expect(labels.every((l) => l.kinds.has("recipe"))).toBe(true);
    const recipeWithLabels = getRecipes(doc).filter((r) => (r.labels ?? []).length > 0);
    expect(recipeWithLabels.length).toBeGreaterThan(40);

    const again = importBundle(doc, parsed.value, makeOptions());
    expect(again.recipes_to_create).toEqual([]);
    expect(again.versions_to_add).toEqual([]);
    expect(getRecipes(doc)).toHaveLength(50);
  });
});

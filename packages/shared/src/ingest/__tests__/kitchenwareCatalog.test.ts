import { describe, expect, it } from "vitest";
import { ingredient } from "../../export/__tests__/fixtures.ts";
import type { IngredientNormalizer } from "../ingredientNormalizer.ts";
import { ingestIngredientLines, KitchenwareCatalog } from "../kitchenwareCatalog.ts";

const CUP = { value: { numerator: 1, denominator: 1 }, unit: "cup" } as const;
const TSP = { value: { numerator: 2, denominator: 1 }, unit: "tsp" } as const;

describe("KitchenwareCatalog", () => {
  it("gives one ingredient to names that share a name key", () => {
    const catalog = new KitchenwareCatalog();
    const a = catalog.idFor("Cherry Tomatoes", CUP);
    const b = catalog.idFor("cherry  tomato", TSP);
    expect(a).toBe(b);
    const [only] = catalog.usedIngredients();
    expect(catalog.usedIngredients()).toHaveLength(1);
    expect(only?.name).toBe("Cherry Tomatoes");
    expect(only?.default_measurement_value).toEqual(CUP);
  });

  it("derives ids from the name key, so a second catalog agrees", () => {
    expect(new KitchenwareCatalog().idFor("Egg", undefined)).toBe(
      new KitchenwareCatalog().idFor("eggs", undefined),
    );
  });

  it("defaults the amount to one whole when the first line had none", () => {
    const catalog = new KitchenwareCatalog();
    catalog.idFor("salt", undefined);
    expect(catalog.usedIngredients()[0]?.default_measurement_value).toEqual({
      value: { numerator: 1, denominator: 1 },
      unit: "whole",
    });
  });

  it("reuses the id of a seeded ingredient, and lists only what was used", () => {
    const flour = ingredient("flour", "Flour");
    const sugar = ingredient("sugar", "Sugar");
    const catalog = new KitchenwareCatalog([flour, sugar]);
    expect(catalog.idFor("flours", TSP)).toBe(flour.id);
    expect(catalog.usedIngredients().map((i) => i.id)).toEqual([flour.id]);
  });
});

describe("ingestIngredientLines", () => {
  const lines = [
    { raw: "1 cup flour", quantity: 1, unit: "cup", name: "flour" },
    { raw: "2 eggs", quantity: 2, unit: "egg", name: "" },
    { raw: "1 cup Flour, sifted", quantity: 1, unit: "cup", name: "Flour" },
  ];

  it("turns lines into ingredient rows that share ingredients", () => {
    const catalog = new KitchenwareCatalog();
    const { items, needs_review } = ingestIngredientLines(lines, catalog, { idSeed: "recipe-1" });
    expect(items.map((i) => i.kind)).toEqual(["ingredient", "ingredient", "ingredient"]);
    expect(items[0]?.ingredient_id).toBe(items[2]?.ingredient_id);
    expect(items[0]?.customAmount).toEqual(CUP);
    expect(catalog.usedIngredients().map((i) => i.name)).toEqual(["flour", "egg"]);
    expect(needs_review).toEqual([{ raw: "2 eggs", reason: 'name taken from the unit "egg"' }]);
  });

  it("gives the same row ids on every run and different ids to different recipes", () => {
    const run = (idSeed: string) =>
      ingestIngredientLines(lines, new KitchenwareCatalog(), { idSeed }).items.map((i) => i.id);
    expect(run("a")).toEqual(run("a"));
    expect(run("a")).not.toEqual(run("b"));
    expect(new Set(run("a")).size).toBe(3);
  });

  it("uses a supplied normalizer instead of the baseline", () => {
    const upper: IngredientNormalizer = (line) => ({ name: line.raw.toUpperCase() });
    const catalog = new KitchenwareCatalog();
    ingestIngredientLines([{ raw: "pepper" }], catalog, { idSeed: "x", normalizer: upper });
    expect(catalog.usedIngredients()[0]?.name).toBe("PEPPER");
  });

  it("puts a note on the row", () => {
    const { items } = ingestIngredientLines(
      [{ raw: "3 cloves garlic", quantity: 3, unit: "clove", name: "garlic" }],
      new KitchenwareCatalog(),
      { idSeed: "x" },
    );
    expect(items[0]?.notes).toEqual(["clove"]);
  });
});

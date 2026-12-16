import type { Ingredient, KitchenwareKind, KitchenwareLabel } from "@recipe-book/shared";
import { IngredientId, KitchenwareLabelId, fixedId } from "@recipe-book/shared";
import { describe, expect, it } from "vitest";
import { buildIngredientTree } from "../buildIngredientTree.ts";
import type { ReadonlyDeep } from "type-fest";

// Label fixtures
const FAT_LABEL = {
  label_type: "kitchenware",
  id: fixedId(KitchenwareLabelId, "fat"),
  name: "fat",
  kinds: new Set<KitchenwareKind>(["ingredient"]),
} as const satisfies ReadonlyDeep<KitchenwareLabel>;
const SOLID_LABEL = {
  label_type: "kitchenware",
  id: fixedId(KitchenwareLabelId, "solid"),
  name: "solid",
  kinds: new Set<KitchenwareKind>(["ingredient"]),
} as const satisfies ReadonlyDeep<KitchenwareLabel>;
const LIQUID_LABEL = {
  label_type: "kitchenware",
  id: fixedId(KitchenwareLabelId, "liquid"),
  name: "liquid",
  kinds: new Set<KitchenwareKind>(["ingredient"]),
} as const satisfies ReadonlyDeep<KitchenwareLabel>;
const BAKING_LABEL = {
  label_type: "kitchenware",
  id: fixedId(KitchenwareLabelId, "baking"),
  name: "baking",
  kinds: new Set<KitchenwareKind>(["ingredient"]),
} as const satisfies ReadonlyDeep<KitchenwareLabel>;

const ALL_LABELS = [
  FAT_LABEL,
  SOLID_LABEL,
  LIQUID_LABEL,
  BAKING_LABEL,
] as const satisfies ReadonlyDeep<KitchenwareLabel[]>;

// Ingredient fixtures
const DAIRY = {
  kind: "ingredient",
  id: fixedId(IngredientId, "dairy"),
  name: "Dairy",
  default_measurement_value: { value: { numerator: 1, denominator: 1 }, unit: "cup" as const },
  labels: new Set<KitchenwareLabelId>(),
} as const satisfies ReadonlyDeep<Ingredient>;
const BUTTER = {
  kind: "ingredient",
  id: fixedId(IngredientId, "butter"),
  name: "Butter",
  default_measurement_value: { value: { numerator: 1, denominator: 1 }, unit: "cup" as const },
  labels: new Set([FAT_LABEL.id, SOLID_LABEL.id]),
  parent_id: fixedId(IngredientId, "dairy"),
} as const satisfies ReadonlyDeep<Ingredient>;
const MILK = {
  kind: "ingredient",
  id: fixedId(IngredientId, "milk"),
  name: "Milk",
  default_measurement_value: { value: { numerator: 1, denominator: 1 }, unit: "cup" as const },
  labels: new Set([LIQUID_LABEL.id]),
  parent_id: fixedId(IngredientId, "dairy"),
} as const satisfies ReadonlyDeep<Ingredient>;
const FLOUR = {
  kind: "ingredient",
  id: fixedId(IngredientId, "flour"),
  name: "Flour",
  default_measurement_value: { value: { numerator: 1, denominator: 1 }, unit: "cup" as const },
  labels: new Set([BAKING_LABEL.id]),
} as const satisfies ReadonlyDeep<Ingredient>;

describe("buildIngredientTree", () => {
  it("returns empty array for empty input", () => {
    expect(buildIngredientTree([], [])).toEqual([]);
  });

  it("returns a flat list when no parents are set", () => {
    const rows = buildIngredientTree([FLOUR, BUTTER], ALL_LABELS);
    expect(rows).toHaveLength(2);
    expect(rows.every((r) => r.subRows.length === 0)).toBe(true);
  });

  it("nests children under their parent", () => {
    const rows = buildIngredientTree([DAIRY, BUTTER, MILK], ALL_LABELS);
    expect(rows).toHaveLength(1);
    const dairyRow = rows[0]!;
    expect(dairyRow.id).toBe(fixedId(IngredientId, "dairy"));
    expect(dairyRow.subRows).toHaveLength(2);
    const childIds = dairyRow.subRows.map((r) => r.id).sort();
    expect(childIds).toContain(fixedId(IngredientId, "butter"));
    expect(childIds).toContain(fixedId(IngredientId, "milk"));
  });

  it("populates parent_name from sibling data", () => {
    const rows = buildIngredientTree([DAIRY, BUTTER], ALL_LABELS);
    const dairyRow = rows[0]!;
    const butterRow = dairyRow.subRows[0]!;
    expect(butterRow.parent_name).toBe("Dairy");
  });

  it("leaves parent_name empty when no parent_id", () => {
    const rows = buildIngredientTree([FLOUR], ALL_LABELS);
    expect(rows[0]!.parent_name).toBe("");
  });

  it("treats unknown parent_id as a root-level row and uses id as parent_name fallback", () => {
    const orphan = {
      ...BUTTER,
      id: fixedId(IngredientId, "salted_butter"),
      parent_id: fixedId(IngredientId, "nonexistent"),
    } as const satisfies ReadonlyDeep<Ingredient>;
    const rows = buildIngredientTree([orphan], []);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.parent_name).toBe(fixedId(IngredientId, "nonexistent"));
  });

  it("sorts root rows alphabetically by name", () => {
    const rows = buildIngredientTree([FLOUR, DAIRY], ALL_LABELS);
    expect(rows.map((r) => r.name)).toEqual(["Dairy", "Flour"]);
  });

  it("sorts child rows alphabetically within each parent", () => {
    const rows = buildIngredientTree([DAIRY, MILK, BUTTER], ALL_LABELS);
    const children = rows[0]!.subRows.map((r) => r.name);
    expect(children).toEqual(["Butter", "Milk"]);
  });

  it("resolves label IDs to names on each row", () => {
    const rows = buildIngredientTree([BUTTER, DAIRY], ALL_LABELS);
    const dairyRow = rows.find((r) => r.id === fixedId(IngredientId, "dairy"))!;
    const butterRow = dairyRow.subRows[0]!;
    expect(butterRow.labels).toEqual(["fat", "solid"]);
  });

  it("preserves all Ingredient fields on each row", () => {
    const rows = buildIngredientTree([BUTTER, DAIRY], ALL_LABELS);
    const dairyRow = rows.find((r) => r.id === fixedId(IngredientId, "dairy"))!;
    const butterRow = dairyRow.subRows[0]!;
    expect(butterRow.name).toBe("Butter");
    expect(butterRow.default_measurement_value).toEqual({
      value: { numerator: 1, denominator: 1 },
      unit: "cup",
    });
    expect(butterRow.labels).toEqual(["fat", "solid"]);
    expect(butterRow.parent_id).toBe(fixedId(IngredientId, "dairy"));
    expect(butterRow.kind).toBe("ingredient");
  });
});

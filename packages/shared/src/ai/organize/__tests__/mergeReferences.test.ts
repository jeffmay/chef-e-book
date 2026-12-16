import { describe, expect, it } from "vitest";
import { fixedId } from "../../../types/ids.ts";
import { ContainerId, IngredientId } from "../../../types/kitchenware.ts";
import type { Measurement } from "../../../types/measurement.ts";
import {
  RecipeId,
  RecipeIngredientId,
  type RecipeVersion,
  RecipeVersionId,
  SectionItemId,
} from "../../../types/recipe.ts";
import { type MergedReference, mergeNote, mergeVersionReferences } from "../mergeReferences.ts";

const SOURCE = fixedId(IngredientId, "garnish");
const TARGET = fixedId(IngredientId, "parsley");
const CUP = { value: { numerator: 1, denominator: 1 }, unit: "cup" } as const satisfies Measurement;
const TBSP = {
  value: { numerator: 2, denominator: 1 },
  unit: "tbsp",
} as const satisfies Measurement;
const itemId = (name: string) => fixedId(SectionItemId, name);

const row = (name: string, ingredient_id: IngredientId, customAmount?: Measurement) => ({
  kind: "ingredient" as const,
  id: itemId(name),
  ingredient_id,
  ...(customAmount !== undefined && { customAmount }),
});

const version = {
  id: fixedId(RecipeVersionId, "v1"),
  recipe_id: fixedId(RecipeId, "soup"),
  description: "Untested",
  ingredients: [{ id: fixedId(RecipeIngredientId, "r1"), ingredient_id: SOURCE }],
  sections: [
    {
      kind: "section",
      id: itemId("top"),
      contents: [
        { ...row("loose", SOURCE), notes: ["Wash first"] },
        {
          kind: "container",
          id: itemId("bowl"),
          container_id: fixedId(ContainerId, "bowl"),
          descriptor: "",
          contents: [row("inside", SOURCE, CUP)],
        },
        {
          kind: "instruction",
          id: itemId("stir"),
          instruction: "Stir",
          ingredient_ids: [TARGET, SOURCE],
        },
      ],
    },
  ],
  created_at: 1,
} as const satisfies RecipeVersion;

const merged = new Map<string, MergedReference>([
  [SOURCE, { target: TARGET, note: "for garnish", amount: TBSP }],
]);

describe("mergeNote", () => {
  it.each([
    ["Chopped Fresh Parsley for garnish", "Chopped Fresh Parsley", "for garnish"],
    ["chopped fresh parsley (to serve)", "Chopped Fresh Parsley", "to serve"],
    ["Fresh Onions, chopped", "Onion", "Fresh chopped"],
    ["Coriander", "Cilantro", "Coriander"],
  ])("keeps what %s says that %s does not", (source, target, note) => {
    expect(mergeNote(source, target)).toBe(note);
  });

  it("is nothing when the target says every word", () => {
    expect(mergeNote("Onions", "Red Onion")).toBeUndefined();
  });
});

describe("mergeVersionReferences", () => {
  it("points every reference at the target, with a note and the amount rows showed", () => {
    const result = mergeVersionReferences(version, merged);

    expect(result.ingredients).toEqual([
      { id: fixedId(RecipeIngredientId, "r1"), ingredient_id: TARGET, amount: TBSP },
    ]);
    expect(result.sections[0]?.contents).toEqual([
      { ...row("loose", TARGET, TBSP), notes: ["Wash first", "for garnish"] },
      expect.objectContaining({
        contents: [{ ...row("inside", TARGET, CUP), notes: ["for garnish"] }],
      }),
      expect.objectContaining({ ingredient_ids: [TARGET] }),
    ]);
  });

  it("leaves the version it was given as it was", () => {
    const before = structuredClone(version);

    mergeVersionReferences(version, merged);

    expect(version).toEqual(before);
  });
});

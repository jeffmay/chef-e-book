import { describe, expect, it } from "vitest";
import type { ExportSource } from "../../../export/buildExport.ts";
import { makeBundle } from "../../../import/__tests__/importFixtures.ts";
import { COMMON_EQUIPMENT } from "../../../kitchenware/commonEquipment.ts";
import { fixedId } from "../../../types/ids.ts";
import { type Ingredient, IngredientId } from "../../../types/kitchenware.ts";
import { type Recipe, RecipeId, RecipeVersionId, SectionItemId } from "../../../types/recipe.ts";
import { applyInstructionSuggestions } from "../applyInstructionSuggestions.ts";
import { collectInterpretableBlocks } from "../collectInterpretableBlocks.ts";
import type { InterpretedStep } from "../interpretWire.ts";

const EGG_ID = fixedId(IngredientId, "egg");
const RECIPE_ID = fixedId(RecipeId, "cake");
const VERSION_ID = fixedId(RecipeVersionId, "v1");
const BLOCK_ID = fixedId(SectionItemId, "block");
const OVEN = COMMON_EQUIPMENT[0];

const EGG = {
  kind: "ingredient",
  id: EGG_ID,
  name: "Egg",
  default_measurement_value: { value: { numerator: 1, denominator: 1 }, unit: "cup" },
  labels: new Set<never>(),
} as const satisfies Ingredient;

const TEXT = "Beat the egg until pale.  Bake for 20 minutes until golden.";

const CAKE = {
  id: RECIPE_ID,
  title: "Cake",
  created_at: 1,
  updated_at: 1,
  versions: [
    {
      id: VERSION_ID,
      recipe_id: RECIPE_ID,
      description: "v1",
      ingredients: [],
      created_at: 1,
      sections: [
        {
          kind: "section",
          id: fixedId(SectionItemId, "intro"),
          contents: [{ kind: "text_block", id: fixedId(SectionItemId, "hello"), text: "A cake." }],
        },
        {
          kind: "section",
          id: fixedId(SectionItemId, "method"),
          header: "Directions",
          contents: [
            { kind: "ingredient", id: fixedId(SectionItemId, "row"), ingredient_id: EGG_ID },
            { kind: "text_block", id: BLOCK_ID, text: TEXT, notes: ["Mind the oven"] },
          ],
        },
      ],
    },
  ],
} as const satisfies Recipe;

const BUNDLE = makeBundle({ ingredients: [EGG], recipes: [CAKE] });

const EMPTY_BOOK = {
  ingredients: [],
  containers: [],
  labels: [],
  recipe_labels: [],
  recipe_folders: [],
  recipes: [],
} as const satisfies ExportSource;

const JOBS = collectInterpretableBlocks(BUNDLE, EMPTY_BOOK, { skipPresent: true });

const step = (
  instruction: string,
  description: string,
  extra: Partial<InterpretedStep> = {},
): InterpretedStep => ({ instruction, description, ingredient_ids: [], ...extra });

function apply(steps: InterpretedStep[], rejected?: ReadonlySet<string>) {
  const result = applyInstructionSuggestions(
    BUNDLE,
    JOBS,
    [{ recipe_id: RECIPE_ID, blocks: [{ id: BLOCK_ID, steps }] }],
    { ...(rejected && { rejected }) },
  );
  const contents = result.bundle.recipes[0]?.versions[0]?.sections[1]?.contents ?? [];
  return { ...result, instructions: contents.filter((c) => c.kind === "instruction"), contents };
}

describe("collectInterpretableBlocks", () => {
  it("asks about the method, not the introduction, with the recipe's own ingredients", () => {
    expect(JOBS).toEqual([
      {
        recipe_id: RECIPE_ID,
        ingredients: [{ id: EGG_ID, name: "Egg" }],
        blocks: [{ id: BLOCK_ID, text: TEXT }],
      },
    ]);
  });

  it("can leave out a version the book already has", () => {
    const book = { ...EMPTY_BOOK, recipes: [CAKE] };

    expect(collectInterpretableBlocks(BUNDLE, book, { skipPresent: true })).toEqual([]);
    expect(collectInterpretableBlocks(BUNDLE, book, { skipPresent: false })).toHaveLength(1);
  });
});

describe("applyInstructionSuggestions", () => {
  it("splits a block into steps that share its text", () => {
    const { instructions } = apply([
      step("Beat", "beat the egg", { ingredient_ids: [EGG_ID, "made-up"] }),
      step("Bake", "Bake for 20 minutes", { equipment_id: OVEN.id, duration_seconds: 1200 }),
    ]);

    expect(instructions).toEqual([
      {
        kind: "instruction",
        id: BLOCK_ID,
        instruction: "Beat",
        description: "Beat the egg until pale.",
        ingredient_ids: [EGG_ID],
        notes: ["Mind the oven"],
      },
      {
        kind: "instruction",
        id: expect.not.stringMatching(BLOCK_ID),
        instruction: "Bake",
        description: "Bake for 20 minutes until golden.",
        equipment_id: OVEN.id,
        duration_seconds: 1200,
      },
    ]);
  });

  it("keeps the whole text on one step when the pieces cannot be found", () => {
    const { instructions } = apply([step("Beat", "Whisk the eggs"), step("Bake", "Bake it")]);

    expect(instructions).toHaveLength(1);
    expect(instructions[0]).toMatchObject({
      instruction: "Beat",
      description: "Beat the egg until pale. Bake for 20 minutes until golden.",
    });
  });

  it("leaves a rejected block as text but still lists it", () => {
    const { contents, rows } = apply(
      [step("Beat", "Beat the egg", { ingredient_ids: [EGG_ID] })],
      new Set([`${RECIPE_ID}/${BLOCK_ID}`]),
    );

    expect(contents.map((c) => c.kind)).toEqual(["ingredient", "text_block"]);
    expect(rows).toEqual([
      {
        suggestion_id: `${RECIPE_ID}/${BLOCK_ID}`,
        recipe_title: "Cake",
        text: TEXT,
        steps: [{ instruction: "Beat", ingredient_names: ["Egg"] }],
      },
    ]);
  });
});

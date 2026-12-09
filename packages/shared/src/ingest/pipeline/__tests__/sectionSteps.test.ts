import { describe, expect, it } from "vitest";
import { fixedId } from "../../../types/ids.ts";
import { IngredientId } from "../../../types/kitchenware.ts";
import { SectionItemId } from "../../../types/recipe.ts";
import {
  DEFAULT_SECTION_STEPS,
  directionsSectionStep,
  ingredientsSectionStep,
  introSectionStep,
  type SectionStepInput,
} from "../sectionSteps.ts";

const item = {
  kind: "ingredient" as const,
  id: fixedId(SectionItemId, "i1"),
  ingredient_id: fixedId(IngredientId, "salt"),
};

const input = (
  over: Partial<SectionStepInput["candidate"]> = {},
  items = [item],
): SectionStepInput => ({
  candidate: {
    title: "Soup",
    ingredient_lines: [],
    steps: ["Boil.", "Serve."],
    labels: [],
    description: "Warm.",
    notes: ["Author: Pat"],
    ...over,
  },
  items,
  seed: "soup",
});

describe("section steps", () => {
  it("lists the default steps in section order", () => {
    expect(DEFAULT_SECTION_STEPS.map((s) => s.info.id)).toEqual([
      "intro_section",
      "ingredients_section",
      "directions_section",
    ]);
  });

  it("intro_section needs a description or notes", () => {
    expect(introSectionStep.build(input())?.contents).toHaveLength(1);
    expect(introSectionStep.build(input({ description: "", notes: [] }))).toBeUndefined();
  });

  it("ingredients_section is headed Ingredients, and absent without rows", () => {
    expect(ingredientsSectionStep.build(input())?.header).toBe("Ingredients");
    expect(ingredientsSectionStep.build(input({}, []))).toBeUndefined();
  });

  it("directions_section makes one text block per step, and is absent without steps", () => {
    const section = directionsSectionStep.build(input());
    expect(section?.header).toBe("Directions");
    expect(section?.contents.map((c) => c.kind)).toEqual(["text_block", "text_block"]);
    expect(directionsSectionStep.build(input({ steps: [] }))).toBeUndefined();
  });
});

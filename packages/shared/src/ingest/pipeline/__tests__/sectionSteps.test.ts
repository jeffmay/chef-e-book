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
  items: SectionStepInput["items"] = [item],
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

  it("puts each group of lines or steps in a sub-section, after what is in none", () => {
    const second = { ...item, id: fixedId(SectionItemId, "i2") };
    const grouped = input(
      {
        ingredient_lines: [{ raw: "salt" }, { raw: "sea salt" }],
        ingredient_groups: [{ name: "Topping", start: 1, count: 1 }],
        steps: ["Boil.", "", "Serve."],
        step_groups: [
          { name: "Cook", start: 0, count: 2 },
          // Claims a step that is taken, and one that is not there
          { name: "Again", start: 0, count: 1 },
          { name: "After", start: 9, count: 1 },
        ],
      },
      [item, second],
    );
    expect(ingredientsSectionStep.build(grouped)?.contents).toMatchObject([
      { kind: "ingredient", id: item.id },
      { kind: "section", header: "Topping", contents: [{ id: second.id }] },
    ]);
    expect(directionsSectionStep.build(grouped)?.contents).toMatchObject([
      { kind: "text_block", text: "Serve." },
      { kind: "section", header: "Cook", contents: [{ text: "Boil." }] },
    ]);
  });

  it("leaves ingredient groups out when the rows are not one for one with the lines", () => {
    const merged = input({
      ingredient_lines: [{ raw: "salt" }, { raw: "salt" }],
      ingredient_groups: [{ name: "Topping", start: 0, count: 1 }],
    });
    expect(ingredientsSectionStep.build(merged)?.contents).toMatchObject([{ kind: "ingredient" }]);
  });
});

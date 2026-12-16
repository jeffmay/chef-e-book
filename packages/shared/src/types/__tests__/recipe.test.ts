import { describe, expect, it } from "vitest";
import { fixedId } from "../ids.ts";
import { ContainerId, EquipmentId, IngredientId } from "../kitchenware.ts";
import {
  type ContainerItem,
  type IngredientItem,
  type Instruction,
  isContainerItem,
  isIngredientItem,
  isInstruction,
  isSection,
  isTextBlock,
  RecipeIngredient,
  RecipeIngredientId,
  type Section,
  type SectionItem,
  SectionItemId,
  type TextBlock,
} from "../recipe.ts";

describe("recipe item type guards", () => {
  const ingredientItem = {
    kind: "ingredient",
    id: fixedId(SectionItemId, "item-1"),
    ingredient_id: fixedId(IngredientId, "butter"),
    customAmount: { value: { numerator: 1, denominator: 2 }, unit: "cup" },
  } as const satisfies IngredientItem;

  const containerItem = {
    kind: "container",
    id: fixedId(SectionItemId, "item-2"),
    container_id: fixedId(ContainerId, "bowl"),
    descriptor: "large",
    contents: [],
  } as const satisfies ContainerItem;

  const section = {
    kind: "section",
    id: fixedId(SectionItemId, "item-3"),
    header: "Wet ingredients",
    contents: [],
  } as const satisfies Section;

  const textBlock = {
    kind: "text_block",
    id: fixedId(SectionItemId, "item-4"),
    text: "Whisk until combined.",
  } as const satisfies TextBlock;

  const instruction = {
    kind: "instruction",
    id: fixedId(SectionItemId, "item-5"),
    equipment_id: fixedId(EquipmentId, "oven"),
    instruction: "Bake at 350°F",
    duration_seconds: 1200,
  } as const satisfies Instruction;

  const allItems = [
    ingredientItem,
    containerItem,
    section,
    textBlock,
    instruction,
  ] as const satisfies SectionItem[];

  it("isIngredientItem identifies only ingredient items", () => {
    expect(allItems.filter(isIngredientItem)).toEqual([ingredientItem]);
  });

  it("isContainerItem identifies only container items", () => {
    expect(allItems.filter(isContainerItem)).toEqual([containerItem]);
  });

  it("is_section_label identifies only section labels", () => {
    expect(allItems.filter(isSection)).toEqual([section]);
  });

  it("is_instruction_block identifies only instruction blocks", () => {
    expect(allItems.filter(isTextBlock)).toEqual([textBlock]);
  });

  it("is_equipment_instruction identifies only equipment instructions", () => {
    expect(allItems.filter(isInstruction)).toEqual([instruction]);
  });
});

describe("IngredientItem", () => {
  const oneTbsp = { value: { numerator: 1, denominator: 1 }, unit: "tbsp" } as const;

  it("accepts an item without a custom amount", () => {
    const item: IngredientItem = {
      kind: "ingredient",
      id: fixedId(SectionItemId, "item-1"),
      ingredient_id: fixedId(IngredientId, "butter"),
    };
    expect(item.customAmount).toBeUndefined();
  });

  it("accepts an item with notes", () => {
    const item = {
      kind: "ingredient",
      id: fixedId(SectionItemId, "item-1"),
      ingredient_id: fixedId(IngredientId, "butter"),
      customAmount: oneTbsp,
      notes: ["add more to taste", "better at room temp"],
    } as const satisfies IngredientItem;
    expect(item.notes).toHaveLength(2);
  });
});

describe("ContainerItem", () => {
  it("requires a descriptor", () => {
    const item = {
      kind: "container",
      id: fixedId(SectionItemId, "item-2"),
      container_id: fixedId(ContainerId, "bowl"),
      descriptor: "wet ingredients",
      contents: [],
    } as const satisfies ContainerItem;
    expect(item.descriptor).toBe("wet ingredients");
  });

  it("accepts an ordered container", () => {
    const item = {
      kind: "container",
      id: fixedId(SectionItemId, "item-2"),
      container_id: fixedId(ContainerId, "bowl"),
      descriptor: "large",
      ordered: true,
      contents: [],
    } as const satisfies ContainerItem;
    expect(item.ordered).toBe(true);
  });
});

describe("Instruction", () => {
  it("accepts ingredient_ids for referenced ingredients", () => {
    const instr = {
      kind: "instruction",
      id: fixedId(SectionItemId, "item-5"),
      instruction: "Mix together",
      ingredient_ids: [fixedId(IngredientId, "butter"), fixedId(IngredientId, "flour")],
    } as const satisfies Instruction;
    expect(instr.ingredient_ids).toHaveLength(2);
  });

  it("accepts a duration in seconds", () => {
    const instr = {
      kind: "instruction",
      id: fixedId(SectionItemId, "item-5"),
      instruction: "Bake",
      duration_seconds: 1800,
    } as const satisfies Instruction;
    expect(instr.duration_seconds).toBe(1800);
  });
});

describe("RecipeIngredient", () => {
  it("accepts an ingredient without amount", () => {
    const ri: RecipeIngredient = {
      id: fixedId(RecipeIngredientId, "ri-1"),
      ingredient_id: fixedId(IngredientId, "butter"),
    };
    expect(ri.amount).toBeUndefined();
  });

  it("accepts an ingredient with an amount", () => {
    const ri = {
      id: fixedId(RecipeIngredientId, "ri-1"),
      ingredient_id: fixedId(IngredientId, "butter"),
      amount: { value: { numerator: 1, denominator: 2 }, unit: "cup" },
    } as const satisfies RecipeIngredient;
    expect(ri.amount?.unit).toBe("cup");
  });

  it("validates via ArkType companion", () => {
    const ri = {
      id: fixedId(RecipeIngredientId, "ri-1"),
      ingredient_id: fixedId(IngredientId, "butter"),
    };
    const result = RecipeIngredient.type(ri);
    expect(result instanceof Error).toBe(false);
  });
});

import { describe, expect, it } from "vitest";
import { mentionedContainers, type NamedContents } from "../prompts/mentionsContainer.ts";

const CREAMED = {
  descriptor: "creamed butter",
  ingredient_names: ["Butter, softened", "White sugar", "Eggs"],
} as const satisfies NamedContents;
const DRY = {
  descriptor: "dry ingredients",
  ingredient_names: ["All-purpose flour", "Salt"],
} as const satisfies NamedContents;
const MARINADE = {
  descriptor: "marinade",
  ingredient_names: ["Soy sauce", "Honey"],
} as const satisfies NamedContents;
const ALL = [CREAMED, DRY, MARINADE];

describe("mentionedContainers", () => {
  it.each([
    ["an ingredient in it", "Gradually add the flour mixture.", [1]],
    ["its descriptor", "Beat into the creamed mixture.", [0]],
    ["a plural", "Pour over the egg mixture.", [0]],
    ["the kind of ingredients", "Mix the dry ingredients together.", [1]],
    ["what it makes", "Reserve the marinade.", [2]],
    ["two at once", "Stir flour mixture into butter mixture.", [0, 1]],
  ])("finds a container by %s", (_by, text, expected) => {
    expect(mentionedContainers(text, ALL)).toEqual(expected);
  });

  it.each([
    "Sift the flour.",
    "Stir the mixture well.",
    "Add the remaining ingredients.",
    "Add the soy sauce.",
    "",
  ])("finds none in %j", (text) => {
    expect(mentionedContainers(text, [CREAMED, DRY])).toEqual([]);
  });

  it("prefers what a container is called to what is in it", () => {
    const egg = { descriptor: "egg wash", ingredient_names: ["Milk"] };
    expect(mentionedContainers("Brush with the egg mixture.", [CREAMED, egg])).toEqual([1]);
  });
});

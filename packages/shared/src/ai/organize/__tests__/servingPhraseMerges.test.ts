import { describe, expect, it } from "vitest";
import type { OrganizeItem } from "../organizeWire.ts";
import { servingPhraseMerges } from "../servingPhraseMerges.ts";

const item = (name: string, ...candidates: string[]): OrganizeItem => ({
  id: name,
  name,
  candidates: candidates.map((c) => ({ id: c, name: c })),
});

const targetOf = (name: string, ...candidates: string[]) => {
  const [suggestion] = servingPhraseMerges([item(name, ...candidates)]).suggestions;
  return suggestion?.decision === "merge" ? suggestion.target_id : undefined;
};

describe("servingPhraseMerges", () => {
  it.each([
    "Chopped Fresh Parsley for garnish",
    "chopped fresh parsley, for garnish",
    "Chopped Fresh Parsley (to serve)",
    "Chopped Fresh Parsley, optional",
    "Chopped Fresh Parsley, plus more for serving",
    "Chopped Fresh Parsley, divided",
    "Chopped Fresh Parsley to taste",
    "Chopped Fresh Parsley, optional, to taste",
    "Chopped Fresh Parsley to garnish with",
    "Chopped Fresh Parsley (for serving with)",
  ])("merges %s into the same words without the phrase", (name) => {
    expect(targetOf(name, "Parsley", "Chopped Fresh Parsley")).toBe("Chopped Fresh Parsley");
  });

  it("leaves an item to the model when nothing is left with that name", () => {
    const { suggestions, remaining } = servingPhraseMerges([
      item("Chopped Parsley for garnish", "Parsley"),
      item("Cheddar Cheese", "Cheese"),
    ]);

    expect(suggestions).toEqual([]);
    expect(remaining.map((i) => i.name)).toEqual(["Chopped Parsley for garnish", "Cheddar Cheese"]);
  });

  it("does not strip a phrase from inside a word", () => {
    expect(targetOf("Optionally Salted Butter", "Salted Butter")).toBeUndefined();
  });
});

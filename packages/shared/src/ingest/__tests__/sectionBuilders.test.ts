import { describe, expect, it } from "vitest";
import {
  buildDirectionsSection,
  buildIngredientsSection,
  buildIntroSection,
} from "../sectionBuilders.ts";
import { ingestIngredientLines, KitchenwareCatalog } from "../kitchenwareCatalog.ts";

describe("buildDirectionsSection", () => {
  it("makes one text block per step, decoded and in order", () => {
    const section = buildDirectionsSection(["Mix.", "  Don&#39;t overmix. ", ""], "r");
    expect(section.header).toBe("Directions");
    expect(section.contents.map((c) => (c.kind === "text_block" ? c.text : "?"))).toEqual([
      "Mix.",
      "Don't overmix.",
    ]);
  });

  it("gives stable, distinct ids", () => {
    const steps = ["One", "One", "Two"];
    const ids = buildDirectionsSection(steps, "r").contents.map((c) => c.id);
    expect(new Set(ids).size).toBe(3);
    expect(buildDirectionsSection(steps, "r").contents.map((c) => c.id)).toEqual(ids);
    expect(buildDirectionsSection(steps, "s").contents.map((c) => c.id)).not.toEqual(ids);
  });
});

describe("buildIntroSection", () => {
  it("holds the description, with facts as notes", () => {
    const section = buildIntroSection("A &amp; B", ["Author: Pat"], "r");
    expect(section?.header).toBeUndefined();
    expect(section?.contents).toMatchObject([
      { kind: "text_block", text: "A & B", notes: ["Author: Pat"] },
    ]);
  });

  it("is absent when there is nothing to say", () => {
    expect(buildIntroSection(undefined, undefined, "r")).toBeUndefined();
    expect(buildIntroSection("  ", [" "], "r")).toBeUndefined();
  });

  it("keeps notes even without a description", () => {
    expect(buildIntroSection(undefined, ["Yield: 4"], "r")?.contents).toMatchObject([
      { text: "", notes: ["Yield: 4"] },
    ]);
  });
});

describe("buildIngredientsSection", () => {
  it("copies the rows under an Ingredients header", () => {
    const { items } = ingestIngredientLines(
      [{ raw: "1 cup flour", quantity: 1, unit: "cup", name: "flour" }],
      new KitchenwareCatalog(),
      { idSeed: "r" },
    );
    const section = buildIngredientsSection(items, "r");
    expect(section.header).toBe("Ingredients");
    expect(section.contents).toEqual(items);
    expect(section.contents[0]).not.toBe(items[0]);
  });
});

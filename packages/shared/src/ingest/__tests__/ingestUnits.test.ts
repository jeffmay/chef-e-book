import { describe, expect, it } from "vitest";
import { mapSourceUnit } from "../ingestUnits.ts";

describe("mapSourceUnit", () => {
  it.each([
    ["cup", "cup"],
    ["Cups", "cup"],
    ["teaspoon", "tsp"],
    ["tablespoons", "tbsp"],
    ["pound", "lb"],
    ["pinch", "pinch"],
    ["gram", "g"],
    ["milliliter", "ml"],
    ["fluid ounce", "fl_oz"],
  ])("reads %s as %s", (word, unit) => {
    expect(mapSourceUnit(word, undefined)).toEqual({ recognized: true, unit });
  });

  it("reads a missing unit as a count", () => {
    expect(mapSourceUnit(undefined, undefined)).toEqual({ recognized: true, unit: "whole" });
    expect(mapSourceUnit("  ", undefined)).toEqual({ recognized: true, unit: "whole" });
  });

  it("settles `ounce` by the source's metric conversion", () => {
    expect(mapSourceUnit("ounce", "g")).toEqual({ recognized: true, unit: "oz" });
    expect(mapSourceUnit("ounce", "ml")).toEqual({ recognized: true, unit: "fl_oz" });
    expect(mapSourceUnit("ounces", undefined)).toEqual({ recognized: true, unit: "oz" });
  });

  it("keeps a word that is not a unit, as a count", () => {
    expect(mapSourceUnit("clove", "count")).toEqual({
      recognized: false,
      unit: "whole",
      word: "clove",
    });
  });
});

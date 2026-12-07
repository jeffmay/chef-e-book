import { describe, expect, it } from "vitest";
import { baselineIngredientNormalizer } from "../ingredientNormalizer.ts";

describe("baselineIngredientNormalizer", () => {
  it("uses the source's name and converts the amount", () => {
    expect(
      baselineIngredientNormalizer({
        raw: "1 cup white sugar",
        quantity: 1,
        unit: "cup",
        name: "white sugar",
      }),
    ).toEqual({
      name: "white sugar",
      amount: { value: { numerator: 1, denominator: 1 }, unit: "cup" },
    });
  });

  it("turns float noise into exact fractions", () => {
    const result = baselineIngredientNormalizer({
      raw: "0.33333334326744 cup white sugar",
      quantity: 0.33333334326744,
      unit: "cup",
      name: "white sugar",
    });
    expect(result.amount).toEqual({ value: { numerator: 1, denominator: 3 }, unit: "cup" });
  });

  it("names a counted thing after its unit word when the name is empty (4 eggs)", () => {
    expect(
      baselineIngredientNormalizer({ raw: "4 eggs", quantity: 4, unit: "egg", name: "" }),
    ).toEqual({
      name: "egg",
      amount: { value: { numerator: 4, denominator: 1 }, unit: "whole" },
      needs_review: true,
      review_reason: 'name taken from the unit "egg"',
    });
  });

  it("keeps a unit word that is not a unit as a note", () => {
    const result = baselineIngredientNormalizer({
      raw: "3 cloves garlic, chopped",
      quantity: 3,
      unit: "clove",
      name: "garlic, chopped",
    });
    expect(result.name).toBe("garlic, chopped");
    expect(result.note).toBe("clove");
    expect(result.amount?.unit).toBe("whole");
    expect(result.needs_review).toBe(true);
  });

  it("recovers a name from the raw line when nothing else is there", () => {
    const result = baselineIngredientNormalizer({
      raw: "1 1/2 cups of all-purpose flour",
      quantity: 1.5,
      unit: "cup",
    });
    expect(result.name).toBe("all-purpose flour");
    expect(result.needs_review).toBe(true);
  });

  it("falls back to the whole raw line, and to no amount, when it must", () => {
    expect(baselineIngredientNormalizer({ raw: "salt to taste" })).toEqual({
      name: "salt to taste",
      needs_review: true,
      review_reason: "name taken from the raw line",
    });
    expect(baselineIngredientNormalizer({ raw: "2" }).name).toBe("2");
  });

  it("decodes entities in the name", () => {
    expect(
      baselineIngredientNormalizer({
        raw: "1 cup confectioners&#39; sugar",
        name: "confectioners&#39; sugar",
        unit: "cup",
        quantity: 1,
      }).name,
    ).toBe("confectioners' sugar");
  });

  describe("a package size stuck to the front of the name", () => {
    const named = (raw: string, name: string, quantity = 1) =>
      baselineIngredientNormalizer({ raw, name, quantity });

    it.each([
      [
        "1 (1 ounce) squares semisweet chocolate, chopped",
        "1 ounce) squares semisweet chocolate, chopped",
        "semisweet chocolate, chopped",
        "1 ounce squares",
      ],
      [
        "1 (14 ounce) can sweetened condensed milk",
        "14 ounce) can sweetened condensed milk",
        "sweetened condensed milk",
        "14 ounce can",
      ],
      [
        "1 (8 ounce) package cream cheese, softened",
        "8 ounce) package cream cheese, softened",
        "cream cheese, softened",
        "8 ounce package",
      ],
      [
        "2 (15 ounce) cans boiling chicken broth",
        "15 ounce) cans boiling chicken broth",
        "boiling chicken broth",
        "15 ounce cans",
      ],
      [
        "1 (5.25 ounce) package frozen vegetarian bacon strips, thawed",
        "5.25 ounce) package frozen vegetarian bacon strips, thawed",
        "frozen vegetarian bacon strips, thawed",
        "5.25 ounce package",
      ],
      [
        "12 (2 inch) unbaked tart shells",
        "2 inch) unbaked tart shells",
        "unbaked tart shells",
        "2 inch",
      ],
    ])("%s", (raw, source, name, note) => {
      const result = named(raw, source);
      expect(result.name).toBe(name);
      expect(result.note).toBe(note);
      expect(result.needs_review).toBeUndefined();
    });

    it("keeps the count as the amount", () => {
      const result = named("2 (15 ounce) cans boiling chicken broth", "15 ounce) cans broth", 2);
      expect(result.amount?.value).toEqual({ numerator: 2, denominator: 1 });
    });

    it("closes a parenthesis the source cut off", () => {
      expect(
        named(
          "4 (8 ounce) filet mignon (beef tenderloin)",
          "8 ounce) filet mignon (beef tenderloin",
        ).name,
      ).toBe("filet mignon (beef tenderloin)");
    });

    it("leaves an ordinary name alone", () => {
      const result = named("1 clove garlic (minced)", "garlic (minced)");
      expect(result.name).toBe("garlic (minced)");
      expect(result.note).toBeUndefined();
    });
  });

  it("settles ounces by the metric unit", () => {
    const weight = baselineIngredientNormalizer({
      raw: "8 ounces ginger",
      quantity: 8,
      unit: "ounce",
      name: "ginger",
      metric_unit: "g",
    });
    expect(weight.amount?.unit).toBe("oz");
    const fluid = baselineIngredientNormalizer({
      raw: "8 ounces milk",
      quantity: 8,
      unit: "ounce",
      name: "milk",
      metric_unit: "ml",
    });
    expect(fluid.amount?.unit).toBe("fl_oz");
  });
});

import { describe, expect, it } from "vitest";
import { createIngredientNormalizer } from "../../ingredientNormalizer.ts";
import {
  closeParenthesesStep,
  convertQuantityStep,
  DEFAULT_INGREDIENT_STEPS,
  decodeEntitiesStep,
  type IngredientDraft,
  type IngredientStep,
  lookupStep,
  mapUnitStep,
  recoverNameStep,
  splitPackageSizeStep,
  startIngredientDraft,
} from "../ingredientSteps.ts";

const draft = (changes: Partial<IngredientDraft> = {}): IngredientDraft => ({
  raw: "",
  name: "",
  notes: [],
  ...changes,
});

describe("startIngredientDraft", () => {
  it("starts with the notes the source set apart, which the steps add to", () => {
    const line = { raw: "2 15oz. cans beans", unit: "cans", name: "beans", notes: ["15oz."] };
    expect(startIngredientDraft(line).notes).toEqual(["15oz."]);
    expect(createIngredientNormalizer()(line).note).toBe("15oz.; cans");
  });
});

describe("each default ingredient step does one job", () => {
  it("decode_entities decodes and trims the line and the name", () => {
    const out = decodeEntitiesStep.apply(
      draft({ raw: " 1 cup confectioners&#39; sugar ", name: " confectioners&#39; sugar " }),
      { raw: "" },
    );
    expect(out).toMatchObject({ raw: "1 cup confectioners' sugar", name: "confectioners' sugar" });
  });

  it("map_unit keeps a real unit and settles ounces by the metric unit", () => {
    const line = { raw: "", unit: "ounce", metric_unit: "ml" };
    expect(mapUnitStep.apply(draft({ name: "milk" }), line).unit).toEqual({
      recognized: true,
      unit: "fl_oz",
    });
    expect(
      mapUnitStep.apply(draft({ name: "ginger" }), { ...line, metric_unit: "g" }).unit,
    ).toEqual({ recognized: true, unit: "oz" });
  });

  it("map_unit uses a unit word that is not a unit as the name, or else as a note, and flags both", () => {
    const eggs = mapUnitStep.apply(draft(), { raw: "4 eggs", unit: "egg" });
    expect(eggs).toMatchObject({ name: "egg", review: 'name taken from the unit "egg"' });
    const garlic = mapUnitStep.apply(draft({ name: "garlic" }), { raw: "", unit: "clove" });
    expect(garlic).toMatchObject({ name: "garlic", notes: ["clove"] });
    expect(garlic.review).toContain("not a unit");
  });

  it("recover_name names a nameless row from the raw line, then from the whole line", () => {
    expect(recoverNameStep.apply(draft({ raw: "2 cups flour" }), { raw: "" })).toMatchObject({
      name: "flour",
      review: "name taken from the raw line",
    });
    expect(recoverNameStep.apply(draft({ raw: "3" }), { raw: "" })).toMatchObject({ name: "3" });
    expect(recoverNameStep.apply(draft({ name: "salt", raw: "salt" }), { raw: "" })).toEqual(
      draft({ name: "salt", raw: "salt" }),
    );
  });

  it("split_package_size moves the package size to the notes", () => {
    const out = splitPackageSizeStep.apply(
      draft({ name: "14 ounce) can sweetened condensed milk" }),
      {
        raw: "",
      },
    );
    expect(out).toMatchObject({ name: "sweetened condensed milk", notes: ["14 ounce can"] });
  });

  it("close_parentheses closes what the source left open", () => {
    expect(
      closeParenthesesStep.apply(draft({ name: "filet mignon (beef" }), { raw: "" }).name,
    ).toBe("filet mignon (beef)");
    expect(closeParenthesesStep.apply(draft({ name: "garlic (minced)" }), { raw: "" }).name).toBe(
      "garlic (minced)",
    );
  });

  it("convert_quantity makes an exact fraction with the mapped unit, or none", () => {
    const withUnit = convertQuantityStep.apply(
      draft({ quantity: 0.33333334326744, unit: { recognized: true, unit: "cup" } }),
      { raw: "" },
    );
    expect(withUnit.amount).toEqual({ value: { numerator: 1, denominator: 3 }, unit: "cup" });
    expect(convertQuantityStep.apply(draft(), { raw: "" }).amount).toBeUndefined();
  });

  it("a step returns a new draft and leaves the one it was given alone", () => {
    const before = draft({ name: "garlic (minced", notes: ["a"] });
    const frozen = structuredClone(before);
    closeParenthesesStep.apply(before, { raw: "" });
    expect(before).toEqual(frozen);
  });
});

describe("the default chain", () => {
  it("has documented steps with unique ids", () => {
    const ids = DEFAULT_INGREDIENT_STEPS.map((s) => s.info.id);
    expect(ids).toEqual([
      "decode_entities",
      "map_unit",
      "recover_name",
      "split_package_size",
      "close_parentheses",
      "convert_quantity",
    ]);
    expect(new Set(ids).size).toBe(ids.length);
    for (const step of DEFAULT_INGREDIENT_STEPS) {
      expect(step.info.summary.length).toBeGreaterThan(10);
      expect(step.info.cost).toBe("free");
    }
  });

  it("starts from the line as given", () => {
    expect(startIngredientDraft({ raw: "1 cup milk", quantity: 1, name: "milk" })).toEqual({
      raw: "1 cup milk",
      name: "milk",
      quantity: 1,
      notes: [],
    });
  });
});

describe("createIngredientNormalizer", () => {
  const line = { raw: "1 (14 ounce) can milk", quantity: 1, name: "14 ounce) can milk" };

  it("runs the default chain with no argument", () => {
    expect(createIngredientNormalizer()(line)).toMatchObject({
      name: "milk",
      note: "14 ounce can",
    });
  });

  it("leaves out a step that is not in the chain", () => {
    const without = DEFAULT_INGREDIENT_STEPS.filter((s) => s.info.id !== "split_package_size");
    expect(createIngredientNormalizer(without)(line).name).toBe("14 ounce) can milk");
  });

  it("uses a replacement for one step and keeps the rest", () => {
    const shout: IngredientStep = {
      info: { ...splitPackageSizeStep.info, id: "split_package_size" },
      apply: (d) => ({ ...d, notes: [...d.notes], name: d.name.toUpperCase() }),
    };
    const steps = DEFAULT_INGREDIENT_STEPS.map((s) =>
      s.info.id === "split_package_size" ? shout : s,
    );
    const out = createIngredientNormalizer(steps)(line);
    expect(out.name).toBe("14 OUNCE) CAN MILK");
    expect(out.amount?.value).toEqual({ numerator: 1, denominator: 1 });
  });

  it("never gives an empty name, even from a chain that finds none", () => {
    const out = createIngredientNormalizer([])({ raw: "mystery", name: "" });
    expect(out).toMatchObject({ name: "mystery", needs_review: true });
  });

  it("joins notes in the order the steps found them", () => {
    const out = createIngredientNormalizer()({
      raw: "3 cloves garlic",
      quantity: 3,
      unit: "clove",
      name: "8 ounce) can garlic",
    });
    expect(out.note).toBe("clove; 8 ounce can");
  });
});

describe("lookupStep", () => {
  const table = new Map([
    [
      "1 (14 ounce) can milk",
      {
        name: "condensed milk",
        note: "sweetened",
        amount: { value: { numerator: 14, denominator: 1 }, unit: "oz" as const },
      },
    ],
  ]);
  const normalizer = createIngredientNormalizer([...DEFAULT_INGREDIENT_STEPS, lookupStep(table)]);

  it("answers a line it knows, and clears the review flag", () => {
    const out = normalizer({
      raw: "1 (14 ounce) can milk",
      quantity: 1,
      name: "14 ounce) can milk",
    });
    expect(out).toEqual({
      name: "condensed milk",
      note: "sweetened",
      amount: { value: { numerator: 14, denominator: 1 }, unit: "oz" },
    });
  });

  it("leaves other lines to the steps around it", () => {
    const out = normalizer({ raw: "4 eggs", quantity: 4, unit: "egg", name: "" });
    expect(out).toMatchObject({ name: "egg", needs_review: true });
  });

  it("describes itself, and its info can be adjusted", () => {
    expect(lookupStep(table).info).toMatchObject({ id: "lookup", cost: "cheap" });
    expect(lookupStep(table, { id: "llm_answers", cost: "expensive" }).info).toMatchObject({
      id: "llm_answers",
      cost: "expensive",
    });
  });
});

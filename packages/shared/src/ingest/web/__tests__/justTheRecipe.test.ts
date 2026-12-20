import { type } from "arktype";
import { describe, expect, it } from "vitest";
import type { SectionItem } from "../../../types/recipe.ts";
import {
  type JustTheRecipeIngredient,
  JustTheRecipeResponse,
  justTheRecipeLine,
  justTheRecipeToCandidate,
} from "../justTheRecipe.ts";
import { buildWebRecipeExport, webRecipeSource } from "../webRecipe.ts";

type Spans = NonNullable<JustTheRecipeIngredient["quantities"]>;

/**
 * An ingredient as JustTheRecipe marks it up. Each amount is `[text, value, unit text, unit id]`,
 * found in order in `name`, so the spans always fit the text.
 */
function marked(
  name: string,
  amounts: readonly (readonly [string, number, string?, string?])[] = [],
  sizes: readonly (readonly [string, number, string, string])[] = [],
): JustTheRecipeIngredient {
  const units: NonNullable<JustTheRecipeIngredient["units"]> = [];
  const spans = (entries: readonly (readonly [string, number, string?, string?])[]): Spans => {
    let from = 0;
    return entries.map(([text, value, unitText, id]) => {
      const start = name.indexOf(text, from);
      if (start < 0) throw new Error(`"${text}" is not in "${name}"`);
      from = start + text.length;
      if (unitText !== undefined && id !== undefined) {
        const unitStart = name.indexOf(unitText, from);
        units.push({ start: unitStart, end: unitStart + unitText.length, id });
        from = unitStart + unitText.length;
      }
      return { start, end: start + text.length, value };
    });
  };
  const quantities = spans(amounts);
  return { name, quantities, sizes: spans(sizes), units };
}

describe("justTheRecipeLine", () => {
  it("splits an amount and a unit from the name", () => {
    expect(
      justTheRecipeLine(marked("2 cups all-purpose flour", [["2", 2, "cups", "cup"]])),
    ).toEqual({
      raw: "2 cups all-purpose flour",
      quantity: 2,
      unit: "cup",
      name: "all-purpose flour",
    });
  });

  it("keeps prep words in the name, tidied", () => {
    expect(justTheRecipeLine(marked("2 eggs , beaten", [["2", 2]]))).toMatchObject({
      quantity: 2,
      name: "eggs, beaten",
    });
  });

  it("keeps other amounts of the same thing as notes", () => {
    const brackets = marked("3/4 cup (12 Tbsp; 170g) unsalted butter", [
      ["3/4", 0.75, "cup", "cup"],
      ["12", 12, "Tbsp", "tablespoon"],
      ["170", 170, "g", "gram"],
    ]);
    expect(justTheRecipeLine(brackets)).toMatchObject({
      quantity: 0.75,
      unit: "cup",
      name: "unsalted butter",
      notes: ["12 Tbsp; 170g"],
    });
    const slash = marked("350g/ 12 oz lasagna sheets", [
      ["350", 350, "g", "gram"],
      ["12", 12, "oz", "ounce"],
    ]);
    expect(justTheRecipeLine(slash)).toMatchObject({
      quantity: 350,
      unit: "gram",
      name: "lasagna sheets",
      notes: ["12 oz"],
    });
  });

  it("takes the low end of a range, noting the whole of it", () => {
    const line = marked("1 – 2 tsp sugar", [
      ["1", 1],
      ["2", 2, "tsp", "teaspoon"],
    ]);
    expect(justTheRecipeLine(line)).toMatchObject({
      quantity: 1,
      unit: "teaspoon",
      name: "sugar",
      notes: ["1 – 2 tsp"],
    });
  });

  it("adds up an amount given in two units", () => {
    const amounts = (joined: string) =>
      marked(`1 cup ${joined} 2 tablespoons sugar`, [
        ["1", 1, "cup", "cup"],
        ["2", 2, "tablespoons", "tablespoon"],
      ]);
    expect(justTheRecipeLine(amounts("plus"))).toMatchObject({
      quantity: 18,
      unit: "tablespoon",
      name: "sugar",
      notes: ["1 cup plus 2 tablespoons"],
    });
    expect(justTheRecipeLine(amounts("minus"))).toMatchObject({ quantity: 14 });
  });

  it("leaves two units that do not convert as they are", () => {
    const line = marked("1 cup plus 20 ml milk", [
      ["1", 1, "cup", "cup"],
      ["20", 20, "ml", "milliliter"],
    ]);
    expect(justTheRecipeLine(line)).toMatchObject({
      quantity: 1,
      unit: "cup",
      name: "plus 20 ml milk",
    });
  });

  it("reads a package and its size apart from what is in it", () => {
    expect(
      justTheRecipeLine(
        marked("2 15oz. cans pinto beans", [["2", 2]], [["15", 15, "oz.", "ounce"]]),
      ),
    ).toMatchObject({ quantity: 2, unit: "cans", name: "pinto beans", notes: ["15oz."] });
    expect(justTheRecipeLine(marked("1 can (14 oz) tomatoes", [["1", 1]]))).toMatchObject({
      quantity: 1,
      unit: "can",
      name: "tomatoes",
      notes: ["14 oz"],
    });
    expect(
      justTheRecipeLine(marked("90g pack prosciutto", [["90", 90, "g", "gram"]])),
    ).toMatchObject({ unit: "gram", name: "prosciutto", notes: ["pack"] });
  });

  it("counts cloves of garlic, but not cloves of nothing", () => {
    expect(justTheRecipeLine(marked("2 cloves garlic, crushed", [["2", 2]]))).toMatchObject({
      unit: "cloves",
      name: "garlic, crushed",
    });
    const cloves = justTheRecipeLine(marked("2 cloves, crushed", [["2", 2]]));
    expect(cloves).toEqual({ raw: "2 cloves, crushed", quantity: 2, name: "cloves, crushed" });
  });

  it("names a line with no amount at its start after the whole line", () => {
    expect(justTheRecipeLine(marked("Salt and pepper"))).toEqual({
      raw: "Salt and pepper",
      name: "Salt and pepper",
    });
    expect(justTheRecipeLine(marked("Juice of 1 lemon", [["1", 1]]))).toEqual({
      raw: "Juice of 1 lemon",
      name: "Juice of 1 lemon",
    });
    // An amount of nothing
    expect(justTheRecipeLine(marked("4 cups", [["4", 4, "cups", "cup"]]))).toEqual({
      raw: "4 cups",
      name: "4 cups",
    });
  });

  it("reads a pinch written without a number", () => {
    expect(justTheRecipeLine(marked("Pinch of nutmeg"))).toEqual({
      raw: "Pinch of nutmeg",
      quantity: 1,
      unit: "pinch",
      name: "nutmeg",
    });
  });

  it("marks a liquid, so its ounces are fluid ounces", () => {
    const line = marked("8 ounces milk", [["8", 8, "ounces", "ounce"]]);
    expect(justTheRecipeLine(line)).not.toHaveProperty("metric_unit");
    expect(justTheRecipeLine({ ...line, items: [{ state: "liquid" }] })).toMatchObject({
      unit: "ounce",
      metric_unit: "ml",
    });
  });
});

const URL_GIVEN = "https://www.example.com/bread";

const BREAD = {
  name: " Banana Bread ",
  sourceUrl: "https://www.example.com/bread/#recipe",
  servings: 12,
  prepTime: 900_000_000,
  cookTime: 3_600_000_000,
  totalTime: 4_500_000_000,
  categories: ["Breakfast, Brunch"],
  cuisines: ["American"],
  notes: "Use ripe bananas.",
  ingredients: [
    marked("2 cups flour", [["2", 2, "cups", "cup"]]),
    marked("3 bananas", [["3", 3]]),
    marked("1 cup icing sugar", [["1", 1, "cup", "cup"]]),
  ],
  ingredientGroups: [
    { name: "Loaf:", start: 0, count: 2 },
    { name: "Icing", start: 2, count: 1 },
  ],
  instructions: [
    { type: "step", text: "Heat the oven." },
    {
      type: "group",
      name: "Loaf:",
      steps: [
        { type: "step", text: "Mix." },
        { type: "step", text: "Bake." },
      ],
    },
    { type: "group", steps: [{ type: "step", text: "Ice it." }] },
  ],
} as const satisfies Parameters<typeof justTheRecipeToCandidate>[0];

describe("JustTheRecipeResponse", () => {
  it("accepts an answer with fields this app does not read", () => {
    const answer = { ...BREAD, version: "1.0.0", extractionType: "web", keywords: ["easy"] };
    expect(JustTheRecipeResponse.type(answer)).not.toBeInstanceOf(type.errors);
  });

  it("refuses an answer whose steps it cannot read, rather than losing them", () => {
    const answer = { ...BREAD, instructions: [{ type: "video", href: "x" }] };
    expect(JustTheRecipeResponse.type(answer)).toBeInstanceOf(type.errors);
  });
});

describe("justTheRecipeToCandidate", () => {
  it("maps the whole recipe", () => {
    expect(justTheRecipeToCandidate(BREAD, URL_GIVEN)).toMatchObject({
      title: "Banana Bread",
      source_url: "https://www.example.com/bread/",
      description: "Use ripe bananas.",
      ingredient_groups: [
        { name: "Loaf", start: 0, count: 2 },
        { name: "Icing", start: 2, count: 1 },
      ],
      steps: ["Heat the oven.", "Mix.", "Bake.", "Ice it."],
      step_groups: [{ name: "Loaf", start: 1, count: 2 }],
      labels: [
        { key: "category", value: "Breakfast" },
        { key: "category", value: "Brunch" },
        { key: "cuisine", value: "American" },
      ],
      total_seconds: 4500,
      notes: ["Yield: 12 servings", "Source: www.example.com"],
    });
  });

  it("falls back to the address asked for, the site's name, and prep plus cooking time", () => {
    const { sourceUrl: _url, totalTime: _total, ...rest } = BREAD;
    const candidate = justTheRecipeToCandidate({ ...rest, name: "" }, URL_GIVEN);
    expect(candidate).toMatchObject({
      title: "Recipe from www.example.com",
      source_url: URL_GIVEN,
      total_seconds: 4500,
    });
  });

  it("introduces a page without notes by its servings and site, in words that show", () => {
    const { notes: _notes, ...rest } = BREAD;
    const candidate = justTheRecipeToCandidate(rest, URL_GIVEN);
    expect(candidate?.description).toBe("Yield: 12 servings · Source: www.example.com");
    expect(candidate?.notes).toBeUndefined();
  });

  it("is undefined for a page with neither ingredients nor steps", () => {
    expect(justTheRecipeToCandidate({ name: "About us" }, URL_GIVEN)).toBeUndefined();
  });
});

/** Every section's header, outermost first. */
function sectionHeaders(items: readonly SectionItem[]): (string | undefined)[] {
  return items.flatMap((item) =>
    item.kind === "section" ? [item.header, ...sectionHeaders(item.contents)] : [],
  );
}

describe("buildWebRecipeExport", () => {
  it("makes a file of the one recipe, with its groups as sub-sections", () => {
    const candidate = justTheRecipeToCandidate(BREAD, URL_GIVEN);
    if (candidate === undefined) throw new Error("expected a recipe");
    const { export: file, report } = buildWebRecipeExport(candidate, 1_800_000_000_000);
    expect(report.warnings).toEqual([]);
    expect(file.ingredients.map((i) => i.name)).toEqual(["bananas", "flour", "icing sugar"]);
    expect(file.recipe_folders).toEqual([]);
    const [recipe] = file.recipes;
    expect(recipe).toMatchObject({
      title: "Banana Bread",
      source_url: "https://www.example.com/bread/",
    });
    expect(recipe?.versions[0]).toMatchObject({
      description: "Imported from www.example.com",
      estimated_time_seconds: 4500,
    });
    expect(sectionHeaders(recipe?.versions[0]?.sections ?? [])).toEqual([
      undefined,
      "Ingredients",
      "Loaf",
      "Icing",
      "Directions",
      "Loaf",
    ]);
    // Reading the page again gives the same recipe, which an import then recognizes
    expect(buildWebRecipeExport(candidate, 1_900_000_000_000).export.recipes[0]?.id).toBe(
      recipe?.id,
    );
  });
});

describe("buildWebRecipeExport's version", () => {
  it("says what the page says, with nothing interpreted or cleaned up", () => {
    const { export: file } = buildWebRecipeExport(
      {
        title: "Dip",
        ingredient_lines: [
          { raw: "1.5 cups beans, drained", quantity: 1.5, unit: "cup", name: "beans, drained" },
          // The default chain would split and close these names
          { raw: "8 oz) package cheese", name: "8 oz) package cheese", notes: ["cold"] },
          { raw: "oil (olive", name: "oil (olive" },
        ],
        steps: ["Mix the beans. Bake for 10 minutes.", "Serve."],
        labels: [],
      },
      1_800_000_000_000,
    );
    const names = new Map(file.ingredients.map((i) => [i.id, i.name]));
    const [ingredients, directions] = file.recipes[0]?.versions[0]?.sections ?? [];

    expect(
      ingredients?.contents.map((item) =>
        item.kind === "ingredient"
          ? [names.get(item.ingredient_id), item.customAmount, item.notes]
          : item.kind,
      ),
    ).toEqual([
      ["beans, drained", { value: { numerator: 3, denominator: 2 }, unit: "cup" }, undefined],
      ["8 oz) package cheese", undefined, ["cold"]],
      ["oil (olive", undefined, undefined],
    ]);
    expect(directions?.contents).toMatchObject([
      { kind: "text_block", text: "Mix the beans. Bake for 10 minutes." },
      { kind: "text_block", text: "Serve." },
    ]);
  });
});

describe("webRecipeSource", () => {
  it("names the site, when there is one", () => {
    const candidate = { title: "Soup", ingredient_lines: [], steps: [], labels: [] };
    expect(webRecipeSource({ ...candidate, source_url: "https://a.example.com/x" })).toBe(
      "a.example.com",
    );
    expect(webRecipeSource(candidate)).toBe("a web page");
  });
});

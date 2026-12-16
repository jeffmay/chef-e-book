import { describe, expect, it } from "vitest";
import type { ExportSource } from "../../../export/buildExport.ts";
import { makeBundle, makeOptions } from "../../../import/__tests__/importFixtures.ts";
import { planImport } from "../../../import/importPlan.ts";
import { fixedId } from "../../../types/ids.ts";
import { type Ingredient, IngredientId, KitchenwareLabelId } from "../../../types/kitchenware.ts";
import {
  type Recipe,
  RecipeId,
  RecipeIngredientId,
  RecipeVersionId,
} from "../../../types/recipe.ts";
import { applyParentSuggestions, type SuggestionEdit } from "../applyParentSuggestions.ts";
import { collectOrganizeItems } from "../collectOrganizeItems.ts";
import type { ParentSuggestion } from "../organizeWire.ts";

const id = (name: string) => fixedId(IngredientId, name);

function ingredient(key: string, name: string, parent?: string): Ingredient {
  return {
    kind: "ingredient",
    id: id(key),
    name,
    default_measurement_value: { value: { numerator: 1, denominator: 1 }, unit: "cup" },
    labels: new Set<never>(),
    ...(parent !== undefined && { parent_id: id(parent) }),
  };
}

function book(...ingredients: Ingredient[]): ExportSource {
  return {
    ingredients,
    containers: [],
    labels: [],
    recipe_labels: [],
    recipe_folders: [],
    recipes: [],
  };
}

const under = (child: string, parent: string): ParentSuggestion => ({
  item_id: id(child),
  decision: "existing",
  parent_id: id(parent),
});

const newParent = (child: string, name: string, ...siblings: string[]): ParentSuggestion => ({
  item_id: id(child),
  decision: "new_parent",
  parent_name: name,
  sibling_ids: siblings.map(id),
});

/** Parent names by child name, once the changed file is planned into the book. */
function plannedParents(
  source: ExportSource,
  bundle: ReturnType<typeof applyParentSuggestions>["bundle"],
  overwrite = false,
) {
  const plan = planImport(source, bundle, makeOptions({ overwrite_kitchenware: overwrite }));
  const all = [...source.ingredients, ...plan.ingredients_to_create, ...plan.ingredients_to_update];
  const byId = new Map(all.map((i) => [String(i.id), i]));
  const parents: Record<string, string> = {};
  for (const entry of byId.values()) {
    const parent = entry.parent_id === undefined ? undefined : byId.get(entry.parent_id);
    if (parent !== undefined) parents[entry.name] = parent.name;
  }
  return parents;
}

describe("collectOrganizeItems", () => {
  it("asks only about the file's ingredients that have candidates, using the book's ids", () => {
    const items = collectOrganizeItems(
      makeBundle({
        ingredients: [ingredient("f1", "Cheddar Cheese"), ingredient("f2", "Flour")],
      }),
      book(ingredient("b1", "Cheese"), ingredient("b2", "Swiss Cheese", "b1")),
    );

    expect(items).toEqual([
      {
        id: id("f1"),
        name: "Cheddar Cheese",
        candidates: [
          { id: id("b1"), name: "Cheese" },
          { id: id("b2"), name: "Swiss Cheese" },
        ],
      },
    ]);
  });

  it("does not offer the parent an ingredient already has", () => {
    const items = collectOrganizeItems(
      makeBundle({
        ingredients: [ingredient("c", "Cheese"), ingredient("f", "Cheddar Cheese", "c")],
      }),
      book(),
    );

    expect(items).toEqual([]);
  });
});

describe("applyParentSuggestions", () => {
  it("puts a new ingredient under one the book has", () => {
    const source = book(ingredient("b", "Cheese"));
    const result = applyParentSuggestions(
      makeBundle({ ingredients: [ingredient("f", "Cheddar Cheese")] }),
      source,
      [under("f", "b")],
      { overwrite: false },
    );

    expect(plannedParents(source, result.bundle)).toEqual({ "Cheddar Cheese": "Cheese" });
    expect(result.rows).toEqual([
      {
        suggestion_id: id("f"),
        child_name: "Cheddar Cheese",
        action: "parent",
        target_name: "Cheese",
        new_target: false,
        edited: false,
        shared_with: [],
        applies: true,
      },
    ]);
  });

  it("makes one new parent however many suggestions name it", () => {
    const result = applyParentSuggestions(
      makeBundle({
        ingredients: [ingredient("r", "Red Onion"), ingredient("w", "White Onion")],
      }),
      book(),
      [newParent("r", "Onion", "w"), newParent("w", "onions", "r")],
      { overwrite: false },
    );

    expect(result.bundle.ingredients).toHaveLength(3);
    expect(plannedParents(book(), result.bundle)).toEqual({
      "Red Onion": "Onion",
      "White Onion": "Onion",
    });
    expect(result.rows.map((r) => r.new_target)).toEqual([true, true]);
  });

  it("slots a new parent between the children and the parent they shared", () => {
    const bundle = makeBundle({
      ingredients: [
        ingredient("d", "Dairy"),
        ingredient("m", "Mozzarella Cheese", "d"),
        ingredient("s", "Swiss Cheese", "d"),
      ],
    });
    const result = applyParentSuggestions(bundle, book(), [newParent("m", "Cheese", "s")], {
      overwrite: false,
    });

    expect(plannedParents(book(), result.bundle)).toEqual({
      Cheese: "Dairy",
      "Mozzarella Cheese": "Cheese",
      "Swiss Cheese": "Cheese",
    });
  });

  it("uses an ingredient already called that instead of making another", () => {
    const source = book(ingredient("b", "Cheese"));
    const result = applyParentSuggestions(
      makeBundle({ ingredients: [ingredient("f", "Cheddar Cheese")] }),
      source,
      [newParent("f", "cheeses")],
      { overwrite: false },
    );

    expect(result.bundle.ingredients).toHaveLength(1);
    expect(plannedParents(source, result.bundle)).toEqual({ "Cheddar Cheese": "Cheese" });
  });

  it("only groups ingredients whose names say the new parent's words", () => {
    const bundle = makeBundle({
      ingredients: [
        ingredient("t", "Tomato Sauce"),
        ingredient("s", "Soy Sauce"),
        ingredient("o", "Tomato"),
      ],
    });

    const result = applyParentSuggestions(bundle, book(), [newParent("t", "Sauce", "s", "o")], {
      overwrite: false,
    });

    expect(plannedParents(book(), result.bundle)).toEqual({
      "Soy Sauce": "Sauce",
      "Tomato Sauce": "Sauce",
    });
  });

  it("makes no parent for a single ingredient", () => {
    const bundle = makeBundle({ ingredients: [ingredient("r", "Red Onion")] });

    const result = applyParentSuggestions(bundle, book(), [newParent("r", "Onion")], {
      overwrite: false,
    });

    expect(result.rows).toEqual([]);
    expect(result.bundle.ingredients).toHaveLength(1);
  });

  describe("an ingredient the book already has", () => {
    const labelId = fixedId(KitchenwareLabelId, "dairy");
    const cheddar = { ...ingredient("b", "Cheddar Cheese"), labels: new Set([labelId]) };
    const source = {
      ...book(cheddar, ingredient("c", "Cheese")),
      labels: [
        { label_type: "kitchenware", id: labelId, name: "dairy", kinds: new Set(["ingredient"]) },
      ],
    } as const satisfies ExportSource;
    const bundle = makeBundle({ ingredients: [ingredient("f", "Mozzarella Cheese")] });
    const suggestions = [under("b", "c"), under("f", "c")];

    it("is left alone without overwrite, and says why", () => {
      const result = applyParentSuggestions(bundle, source, suggestions, { overwrite: false });

      expect(plannedParents(source, result.bundle)).toEqual({ "Mozzarella Cheese": "Cheese" });
      expect(result.rows[0]).toMatchObject({
        child_name: "Cheddar Cheese",
        applies: false,
        reason: expect.stringContaining("Overwrite my kitchenware"),
      });
    });

    it("is moved with overwrite, keeping its labels and id", () => {
      const result = applyParentSuggestions(bundle, source, suggestions, { overwrite: true });
      const plan = planImport(source, result.bundle, makeOptions({ overwrite_kitchenware: true }));

      expect(plan.ingredients_to_update).toEqual([{ ...cheddar, parent_id: id("c") }]);
      expect(result.rows.every((r) => r.applies)).toBe(true);
    });
  });

  it("drops a suggestion that would make a loop of parents", () => {
    const bundle = makeBundle({
      ingredients: [ingredient("a", "Cheese"), ingredient("b", "Cheddar Cheese")],
    });
    const result = applyParentSuggestions(bundle, book(), [under("a", "b"), under("b", "a")], {
      overwrite: false,
    });

    expect(plannedParents(book(), result.bundle)).toEqual({ Cheese: "Cheddar Cheese" });
    expect(result.rows.find((r) => r.child_name === "Cheddar Cheese")).toMatchObject({
      applies: false,
      reason: "Would make a loop of parents.",
    });
  });

  it("leaves out what the person rejected, along with a parent no one else needs", () => {
    const bundle = makeBundle({
      ingredients: [ingredient("r", "Red Onion"), ingredient("w", "White Onion")],
    });
    const result = applyParentSuggestions(bundle, book(), [newParent("r", "Onion", "w")], {
      overwrite: false,
      rejected: new Set([id("r"), id("w")]),
    });

    expect(result.bundle.ingredients).toEqual(bundle.ingredients);
    // The rows stay, so the person can change their mind
    expect(result.rows).toHaveLength(2);
  });
});

const merge = (child: string, target: string): ParentSuggestion => ({
  item_id: id(child),
  decision: "merge",
  target_id: id(target),
});

const edit = (child: string, action: "merge" | "parent", target_name: string) => ({
  [id(child)]: { action, target_name },
});

/** A recipe whose one version lists the ingredient. */
function makeRecipe(key: string, used: Ingredient): Recipe {
  const recipe_id = fixedId(RecipeId, key);
  return {
    id: recipe_id,
    title: key,
    versions: [
      {
        id: fixedId(RecipeVersionId, `${key}-v1`),
        recipe_id,
        description: "Untested",
        ingredients: [{ id: fixedId(RecipeIngredientId, "row"), ingredient_id: used.id }],
        sections: [],
        created_at: 1,
      },
    ],
    created_at: 1,
    updated_at: 1,
  };
}

const GARNISH = [ingredient("p", "Parsley"), ingredient("g", "Parsley for garnish")];

describe("merging", () => {
  const apply = (
    ingredients: Ingredient[],
    suggestions: ParentSuggestion[],
    source: ExportSource = book(),
    overwrite = false,
  ) => applyParentSuggestions(makeBundle({ ingredients }), source, suggestions, { overwrite });

  const namesIn = (result: ReturnType<typeof applyParentSuggestions>) =>
    result.bundle.ingredients.map((i) => i.name).sort();

  it("leaves the merged ingredient out and says what it keeps", () => {
    const result = apply(GARNISH, [merge("g", "p")]);

    expect(namesIn(result)).toEqual(["Parsley"]);
    expect(result.rows).toEqual([
      expect.objectContaining({
        action: "merge",
        child_name: "Parsley for garnish",
        target_name: "Parsley",
        note: "for garnish",
        applies: true,
      }),
    ]);
  });

  it("moves what was under the merged ingredient to its target", () => {
    const result = apply([...GARNISH, ingredient("f", "Flat Parsley", "g")], [merge("g", "p")]);

    expect(plannedParents(book(), result.bundle)).toEqual({ "Flat Parsley": "Parsley" });
  });

  it("follows a chain to its end, and drops the way back", () => {
    const chain = [ingredient("a", "A Salt"), ingredient("b", "B Salt"), ingredient("c", "Salt")];
    const result = apply(chain, [merge("a", "b"), merge("b", "c"), merge("c", "a")]);

    expect(namesIn(result)).toEqual(["Salt"]);
    expect(result.rows.map((r) => [r.child_name, r.target_name, r.applies])).toEqual([
      ["A Salt", "Salt", true],
      ["B Salt", "Salt", true],
      ["Salt", "A Salt", false],
    ]);
  });

  it("sends a parent suggestion to what its parent was merged into", () => {
    const result = apply(
      [...GARNISH, ingredient("f", "Flat Parsley")],
      [merge("g", "p"), under("f", "g")],
    );

    expect(plannedParents(book(), result.bundle)).toEqual({ "Flat Parsley": "Parsley" });
  });

  it("will not merge away an ingredient the book has", () => {
    const source = book(ingredient("g", "Parsley for garnish"), ingredient("p", "Parsley"));
    const result = apply(GARNISH, [merge("g", "p")], source, true);

    expect(result.rows[0]).toMatchObject({
      applies: false,
      reason: "Only ingredients being imported can be merged away.",
      merge_blocked: "Only ingredients being imported can be merged away.",
    });
    expect(namesIn(result)).toEqual(["Parsley", "Parsley for garnish"]);
  });

  it("points the file's recipes at a target the book has", () => {
    const source = book(ingredient("b", "Parsley"));
    const recipe = makeRecipe("soup", ingredient("g", "Parsley for garnish"));
    const result = applyParentSuggestions(
      makeBundle({ ingredients: [GARNISH[1]!], recipes: [recipe] }),
      source,
      [merge("g", "b")],
      { overwrite: false },
    );

    expect(result.bundle.recipes[0]?.versions[0]?.ingredients.map((i) => i.ingredient_id)).toEqual([
      id("b"),
    ]);
    expect(planImport(source, result.bundle, makeOptions()).ingredients_to_create).toEqual([]);
  });
});

describe("several ingredients merged into one new name", () => {
  const label = (key: string) => fixedId(KitchenwareLabelId, key);
  const herbs = [
    { ...ingredient("p", "Parsley Herb"), labels: new Set([label("leafy")]) },
    {
      ...ingredient("d", "Dill Herb"),
      default_measurement_value: { value: { numerator: 2, denominator: 1 }, unit: "tbsp" },
      labels: new Set([label("fresh")]),
    },
  ] as const satisfies Ingredient[];
  const apply = (action: "merge" | "parent") =>
    applyParentSuggestions(
      makeBundle({ ingredients: herbs, recipes: [makeRecipe("soup", herbs[1]!)] }),
      book(),
      [newParent("p", "Herb", "d"), newParent("d", "Herb", "p")],
      {
        overwrite: false,
        edits: {
          [id("p")]: { action, target_name: "Greens" },
          [id("d")]: { action: "merge", target_name: "Greens" },
        },
      },
    );

  it("keeps the labels of every ingredient merged into it", () => {
    const [greens] = apply("merge").bundle.ingredients;

    expect([...(greens?.labels ?? [])].sort()).toEqual([label("fresh"), label("leafy")].sort());
  });

  it("keeps them when another ingredient is only put under it", () => {
    const greens = apply("parent").bundle.ingredients.find((i) => i.name === "Greens");

    expect([...(greens?.labels ?? [])]).toEqual([label("fresh")]);
  });

  it("keeps a row's amount when the new ingredient took another default", () => {
    // Greens takes its default from Parsley, so Dill's rows have to keep their own
    const result = applyParentSuggestions(
      makeBundle({ ingredients: herbs, recipes: [makeRecipe("salad", herbs[1]!)] }),
      book(),
      [newParent("p", "Herb", "d"), newParent("d", "Herb", "p")],
      {
        overwrite: false,
        edits: {
          [id("p")]: { action: "merge", target_name: "Greens" },
          [id("d")]: { action: "merge", target_name: "Greens" },
        },
      },
    );

    expect(result.bundle.recipes[0]?.versions[0]?.ingredients[0]?.amount).toEqual(
      herbs[1]!.default_measurement_value,
    );
  });
});

describe("editing a suggestion", () => {
  const onions = [ingredient("r", "Red Onion"), ingredient("w", "White Onion")];
  const both = [newParent("r", "Onion", "w"), newParent("w", "Onion", "r")];
  const apply = (
    ingredients: Ingredient[],
    suggestions: ParentSuggestion[],
    edits: Record<string, SuggestionEdit>,
    source: ExportSource = book(),
  ) =>
    applyParentSuggestions(makeBundle({ ingredients }), source, suggestions, {
      overwrite: false,
      edits,
    });

  it("says which rows share a new parent", () => {
    const result = apply(onions, both, {});

    expect(result.rows.map((r) => r.shared_with)).toEqual([[id("w")], [id("r")]]);
  });

  it("renames a new parent for the rows edited, and no others", () => {
    const result = apply(onions, both, edit("r", "parent", "Bulb Onion"));

    expect(plannedParents(book(), result.bundle)).toEqual({
      "Red Onion": "Bulb Onion",
      "White Onion": "Onion",
    });
    expect(result.rows.map((r) => r.edited)).toEqual([true, false]);
  });

  it("makes a new parent for one ingredient when a person asks for it", () => {
    const result = apply(
      [onions[0]!],
      [under("r", "b")],
      edit("r", "parent", "Alliums"),
      book(ingredient("b", "Onion")),
    );

    expect(result.rows[0]).toMatchObject({ target_name: "Alliums", new_target: true });
    expect(result.bundle.ingredients.map((i) => i.name).sort()).toEqual(["Alliums", "Red Onion"]);
  });

  it("uses an ingredient the name matches", () => {
    const source = book(ingredient("b", "Vegetables"));
    const result = apply(onions, both, edit("r", "parent", "vegetable"), source);

    expect(result.rows[0]).toMatchObject({ target_name: "Vegetables", new_target: false });
  });

  it("turns a merge into putting it under the target", () => {
    const result = apply(GARNISH, [merge("g", "p")], edit("g", "parent", "Parsley"));

    expect(plannedParents(book(), result.bundle)).toEqual({ "Parsley for garnish": "Parsley" });
  });

  it("merges into a new name, which renames the ingredient and keeps its labels", () => {
    const label = fixedId(KitchenwareLabelId, "herb");
    const labelled = { ...GARNISH[1]!, labels: new Set([label]) };
    const result = apply(
      [GARNISH[0]!, labelled],
      [merge("g", "p")],
      edit("g", "merge", "Curly Parsley"),
    );

    const renamed = result.bundle.ingredients.find((i) => i.name === "Curly Parsley");
    expect([...(renamed?.labels ?? [])]).toEqual([label]);
    expect(result.bundle.ingredients.map((i) => i.name)).not.toContain("Parsley for garnish");
  });

  it("ignores a target that is the ingredient itself", () => {
    const result = apply(GARNISH, [merge("g", "p")], edit("g", "merge", "parsley for garnish"));

    expect(result.rows[0]).toMatchObject({ target_name: "Parsley", edited: false });
  });

  it("still will not make a loop", () => {
    const result = apply(
      [ingredient("a", "Salt"), ingredient("b", "Sea Salt", "a")],
      [under("a", "b")],
      edit("a", "parent", "Sea Salt"),
    );

    expect(result.rows[0]).toMatchObject({
      applies: false,
      reason: "Would make a loop of parents.",
    });
  });
});

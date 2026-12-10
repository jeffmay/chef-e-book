import { describe, expect, it } from "vitest";
import type { ExportSource } from "../../../export/buildExport.ts";
import { makeBundle, makeOptions } from "../../../import/__tests__/importFixtures.ts";
import { planImport } from "../../../import/importPlan.ts";
import { fixedId } from "../../../types/ids.ts";
import { type Ingredient, IngredientId, KitchenwareLabelId } from "../../../types/kitchenware.ts";
import { applyParentSuggestions } from "../applyParentSuggestions.ts";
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
        parent_name: "Cheese",
        new_parent: false,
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
    expect(result.rows.map((r) => r.new_parent)).toEqual([true, true]);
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
    const source: ExportSource = {
      ...book(cheddar, ingredient("c", "Cheese")),
      labels: [
        { label_type: "kitchenware", id: labelId, name: "dairy", kinds: new Set(["ingredient"]) },
      ],
    };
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

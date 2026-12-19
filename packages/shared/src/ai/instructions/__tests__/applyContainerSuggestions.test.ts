import { describe, expect, it } from "vitest";
import type { ExportSource } from "../../../export/buildExport.ts";
import { makeBundle } from "../../../import/__tests__/importFixtures.ts";
import { COMMON_CONTAINERS } from "../../../kitchenware/commonContainers.ts";
import { fixedId } from "../../../types/ids.ts";
import { type Ingredient, IngredientId } from "../../../types/kitchenware.ts";
import {
  type IngredientItem,
  type Recipe,
  RecipeId,
  RecipeVersionId,
  type SectionItem,
  SectionItemId,
} from "../../../types/recipe.ts";
import { applyContainerSuggestions } from "../applyContainerSuggestions.ts";
import { collectInterpretableBlocks } from "../collectInterpretableBlocks.ts";
import type { InferredContainer } from "../interpretWire.ts";

const BUTTER = fixedId(IngredientId, "butter");
const SUGAR = fixedId(IngredientId, "sugar");
const FLOUR = fixedId(IngredientId, "flour");
const SALT = fixedId(IngredientId, "salt");
const RECIPE_ID = fixedId(RecipeId, "cake");
const [BOWL, POT] = COMMON_CONTAINERS;

const ingredient = (id: IngredientId, name: string): Ingredient => ({
  kind: "ingredient",
  id,
  name,
  default_measurement_value: { value: { numerator: 1, denominator: 1 }, unit: "cup" },
  labels: new Set(),
});

const itemId = (name: string) => fixedId(SectionItemId, name);
const row = (name: string, id: IngredientId, cups = 1): IngredientItem => ({
  kind: "ingredient",
  id: itemId(name),
  ingredient_id: id,
  customAmount: { value: { numerator: cups, denominator: 1 }, unit: "cup" },
  notes: [`note on ${name}`],
});
const TEXT: SectionItem = { kind: "text_block", id: itemId("text"), text: "Mix it all." };

const EMPTY_BOOK = {
  ingredients: [],
  containers: [],
  labels: [],
  recipe_labels: [],
  recipe_folders: [],
  recipes: [],
} as const satisfies ExportSource;

function apply(
  contents: SectionItem[],
  containers: InferredContainer[],
  rejected: ReadonlySet<string> = new Set(),
) {
  const recipe: Recipe = {
    id: RECIPE_ID,
    title: "Cake",
    created_at: 1,
    updated_at: 1,
    versions: [
      {
        id: fixedId(RecipeVersionId, "v1"),
        recipe_id: RECIPE_ID,
        description: "v1",
        ingredients: [],
        created_at: 1,
        sections: [{ kind: "section", id: itemId("section"), contents: [...contents, TEXT] }],
      },
    ],
  };
  const bundle = makeBundle({
    ingredients: [
      ingredient(BUTTER, "Butter"),
      ingredient(SUGAR, "Sugar"),
      ingredient(FLOUR, "Flour"),
      ingredient(SALT, "Salt"),
    ],
    recipes: [recipe],
  });
  const jobs = collectInterpretableBlocks(bundle, EMPTY_BOOK, { skipPresent: true });
  const result = applyContainerSuggestions(
    bundle,
    jobs,
    [{ recipe_id: RECIPE_ID, blocks: [], containers }],
    { rejected },
  );
  return {
    bundle,
    rows: result.rows,
    recipe: result.bundle.recipes[0],
    contents: result.bundle.recipes[0]?.versions[0]?.sections[0]?.contents ?? [],
  };
}

const bowlOf = (descriptor: string, ...ids: IngredientId[]): InferredContainer => ({
  container_id: BOWL.id,
  descriptor,
  ingredient_ids: ids,
});

describe("applyContainerSuggestions", () => {
  const rows = [row("r1", BUTTER), row("r2", FLOUR), row("r3", SUGAR), row("r4", SALT)];

  it("moves rows, as they are, into a container where the first of them was", () => {
    const { contents, rows: changes } = apply(rows, [
      bowlOf("creamed butter", BUTTER, SUGAR),
      { ...bowlOf("dry ingredients", SALT, FLOUR), container_id: POT.id },
    ]);

    expect(contents).toMatchObject([
      {
        kind: "container",
        container_id: BOWL.id,
        descriptor: "creamed butter",
        contents: [rows[0], rows[2]],
      },
      { kind: "container", container_id: POT.id, contents: [rows[1], rows[3]] },
      TEXT,
    ]);
    expect(changes).toEqual([
      {
        suggestion_id: `${RECIPE_ID}/container/0`,
        recipe_title: "Cake",
        container_name: "Bowl",
        descriptor: "creamed butter",
        ingredient_names: ["Butter", "Sugar"],
      },
      {
        suggestion_id: `${RECIPE_ID}/container/1`,
        recipe_title: "Cake",
        container_name: "Pot",
        descriptor: "dry ingredients",
        ingredient_names: ["Flour", "Salt"],
      },
    ]);
  });

  it("gives the same container ids every time, all different", () => {
    const inferred = [bowlOf("wet", BUTTER, SUGAR), bowlOf("dry", FLOUR, SALT)];
    const ids = () => apply(rows, inferred).contents.map((item) => item.id);

    expect(ids()).toEqual(ids());
    expect(new Set(ids()).size).toBe(3);
  });

  it("leaves a rejected container's rows loose, without changing the others", () => {
    const { contents, rows: changes } = apply(
      rows,
      // Both want the butter; it stays with the first even though that one is rejected
      [bowlOf("creamed butter", BUTTER, SUGAR), bowlOf("crumb", BUTTER, FLOUR, SALT)],
      new Set([`${RECIPE_ID}/container/0`]),
    );

    expect(changes).toHaveLength(2);
    expect(contents).toMatchObject([
      rows[0],
      { kind: "container", contents: [rows[1], rows[3]] },
      rows[2],
      TEXT,
    ]);
  });

  it("gives an ingredient's rows out in order, one to each container that uses it", () => {
    const batter = row("butter-1", BUTTER, 2);
    const icing = row("butter-2", BUTTER, 1);
    const { contents } = apply(
      [batter, row("r2", FLOUR), icing, row("r3", SUGAR)],
      [bowlOf("batter", BUTTER, FLOUR), bowlOf("icing", SUGAR, BUTTER)],
    );

    expect(contents).toMatchObject([
      { descriptor: "batter", contents: [batter, { ingredient_id: FLOUR }] },
      { descriptor: "icing", contents: [icing, { ingredient_id: SUGAR }] },
      TEXT,
    ]);
  });

  it("groups within the one section that has the most of the rows", () => {
    const { contents } = apply(
      [
        row("r1", BUTTER),
        {
          kind: "section",
          id: itemId("sub"),
          contents: [row("r2", FLOUR), row("r3", SUGAR)],
        },
      ],
      [bowlOf("batter", BUTTER, FLOUR, SUGAR)],
    );

    expect(contents).toMatchObject([
      { kind: "ingredient", ingredient_id: BUTTER },
      { kind: "section", contents: [{ kind: "container", contents: [{}, {}] }] },
      TEXT,
    ]);
  });

  it("leaves rows that are in a container already", () => {
    const existing: SectionItem = {
      kind: "container",
      id: itemId("mine"),
      container_id: POT.id,
      descriptor: "mine",
      contents: [row("r1", BUTTER), row("r2", SUGAR)],
    };
    const result = apply([existing], [bowlOf("creamed butter", BUTTER, SUGAR)]);

    expect(result.rows).toEqual([]);
    expect(result.recipe).toBe(result.bundle.recipes[0]);
  });

  it("ignores an unknown container type, and one left with a single row", () => {
    const { contents, rows: changes } = apply(rows, [
      { ...bowlOf("wet", BUTTER, SUGAR), container_id: "cauldron" },
      bowlOf("dry", FLOUR, fixedId(IngredientId, "elsewhere")),
    ]);

    expect(changes).toEqual([]);
    expect(contents).toEqual([...rows, TEXT]);
  });
});

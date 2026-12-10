import {
  assertNotValidationError,
  createBookUndoManager,
  createRecipe,
  createRecipeFolder,
  deleteRecipeFolder,
  getRecipe,
  randomId,
  RecipeVersionId,
  saveRecipe,
  type Recipe,
} from "@recipe-book/shared";
import { act, renderHook } from "@testing-library/react";
import { createElement, type ReactNode } from "react";
import { beforeEach, describe, expect, it } from "vitest";
import * as Y from "yjs";
import { BookDocContext } from "../../contexts/docContext.ts";
import { flushAsyncEffects } from "../../testUtils.ts";
import { useRecipeStore } from "../useRecipeStore.ts";

let doc: Y.Doc;

beforeEach(() => {
  doc = new Y.Doc();
});

function makeWrapper(bookDoc: Y.Doc) {
  return function Wrapper({ children }: { children: ReactNode }) {
    return createElement(
      BookDocContext.Provider,
      { value: { doc: bookDoc, whenSynced: Promise.resolve() } },
      children,
    );
  };
}

async function renderStore() {
  const rendered = renderHook(() => useRecipeStore(), { wrapper: makeWrapper(doc) });
  await flushAsyncEffects();
  return rendered;
}

/** A recipe with two versions, "Draft" then "Final". */
function createTwoVersionRecipe(title: string): Recipe {
  const recipe = createRecipe(doc, { title, description: "Draft" });
  saveRecipe(doc, recipe.id, {
    title,
    version: {
      id: randomId(RecipeVersionId),
      recipe_id: recipe.id,
      description: "Final",
      ingredients: [],
      sections: [],
      created_at: Date.now(),
    },
    create_new_version: true,
  });
  const stored = getRecipe(doc, recipe.id);
  assertNotValidationError(stored);
  return stored;
}

describe("useRecipeStore — removeVersions", () => {
  it("drops the version from the recipe the list shows", async () => {
    const cake = createTwoVersionRecipe("Cake");
    const { result } = await renderStore();

    act(() =>
      result.current.removeVersions([{ recipe_id: cake.id, version_id: cake.versions[0]!.id }]),
    );

    expect(result.current.recipes[0]?.versions.map((v) => v.description)).toEqual(["Final"]);
  });
});

describe("useRecipeStore — removeRecipesAndVersions", () => {
  it("deletes whole recipes and single versions of the others", async () => {
    const cake = createTwoVersionRecipe("Cake");
    const pie = createTwoVersionRecipe("Pie");
    const { result } = await renderStore();

    act(() =>
      result.current.removeRecipesAndVersions(
        [cake.id],
        [{ recipe_id: pie.id, version_id: pie.versions[0]!.id }],
      ),
    );

    expect(result.current.recipes.map((r) => r.title)).toEqual(["Pie"]);
    expect(result.current.recipes[0]?.versions.map((v) => v.description)).toEqual(["Final"]);
  });

  it("is one undo step that brings back the recipes and the versions", async () => {
    const cake = createTwoVersionRecipe("Cake");
    const pie = createTwoVersionRecipe("Pie");
    const { result } = await renderStore();
    const undoManager = createBookUndoManager(doc);
    undoManager.stopCapturing();

    act(() =>
      result.current.removeRecipesAndVersions(
        [cake.id],
        [{ recipe_id: pie.id, version_id: pie.versions[0]!.id }],
      ),
    );
    expect(result.current.recipes.map((r) => r.title)).toEqual(["Pie"]);

    act(() => undoManager.undo());

    expect(result.current.recipes.map((r) => r.title).sort()).toEqual(["Cake", "Pie"]);
    expect(
      result.current.recipes.find((r) => r.title === "Pie")?.versions.map((v) => v.description),
    ).toEqual(["Draft", "Final"]);
    undoManager.destroy();
  });
});

describe("useRecipeStore — a recipe whose folder is removed", () => {
  it("moves it to the top level when only the folders change", async () => {
    const soups = createRecipeFolder(doc, "Soups");
    createRecipe(doc, { title: "Stew", description: "Draft", parent_folder_id: soups.id });
    const { result } = await renderStore();
    expect(result.current.recipes[0]?.parent_folder_id).toBe(soups.id);

    act(() => deleteRecipeFolder(doc, soups.id));
    expect(result.current.recipes[0]?.parent_folder_id).toBeUndefined();
  });
});

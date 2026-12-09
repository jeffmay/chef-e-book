import {
  createBookUndoManager,
  createRecipe,
  getRecipe,
  getRecipeLabels,
} from "@recipe-book/shared";
import { act, renderHook } from "@testing-library/react";
import { createElement, type ReactNode } from "react";
import * as Y from "yjs";
import { beforeEach, describe, expect, it } from "vitest";
import { BookDocContext } from "../../contexts/docContext.ts";
import { flushAsyncEffects } from "../../testUtils.ts";
import { useRecipeLabelStore } from "../useRecipeLabelStore.ts";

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
  const rendered = renderHook(() => useRecipeLabelStore(), { wrapper: makeWrapper(doc) });
  await flushAsyncEffects();
  return rendered;
}

describe("useRecipeLabelStore", () => {
  it("lists the book's recipe labels and follows changes to them", async () => {
    const { result } = await renderStore();
    expect(result.current.recipeLabels).toEqual([]);
    let id: ReturnType<typeof result.current.findOrCreate> | undefined;
    act(() => {
      id = result.current.findOrCreate("Cuisine", "Thai");
    });
    expect(result.current.recipeLabels).toEqual([
      { label_type: "recipe", id, name: "cuisine:thai", key: "cuisine", value: "thai" },
    ]);
    expect(result.current.nameClash("cuisine:THAI")?.id).toBe(id);
  });

  it("find-or-create by name reuses a label and rejects text that is not key:value", async () => {
    const { result } = await renderStore();
    let a: string | undefined;
    let b: string | undefined;
    let none: string | undefined = "unset";
    act(() => {
      a = result.current.findOrCreateByName("category: soup");
      b = result.current.findOrCreateByName("Category:Soup");
      none = result.current.findOrCreateByName("dairy");
    });
    expect(a).toBe(b);
    expect(none).toBeUndefined();
    expect(getRecipeLabels(doc)).toHaveLength(1);
  });

  it("deleting a label takes it off every recipe, as one undo step", async () => {
    const undo = createBookUndoManager(doc);
    const { result } = await renderStore();
    let label: ReturnType<typeof result.current.findOrCreate> | undefined;
    act(() => {
      label = result.current.findOrCreate("category", "soup");
    });
    if (label === undefined) throw new Error("no label");
    const labelId = label;
    const recipe = createRecipe(doc, { title: "Soup", labels: [labelId] });
    undo.stopCapturing();

    act(() => result.current.deleteRecipeLabels([labelId]));
    expect(result.current.recipeLabels).toEqual([]);
    const after = getRecipe(doc, recipe.id);
    expect(after instanceof Error ? undefined : after.labels).toBeUndefined();

    act(() => {
      undo.undo();
    });
    const restored = getRecipe(doc, recipe.id);
    expect(restored instanceof Error ? undefined : restored.labels).toEqual([labelId]);
    expect(result.current.recipeLabels).toHaveLength(1);
    undo.destroy();
  });
});

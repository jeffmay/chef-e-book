import { createBookUndoManager, createRecipe, getRecipes } from "@recipe-book/shared";
import { act, renderHook } from "@testing-library/react";
import { createElement, type ReactNode } from "react";
import { beforeEach, describe, expect, it } from "vitest";
import * as Y from "yjs";
import { BookDocContext } from "../../contexts/docContext.ts";
import { flushAsyncEffects } from "../../testUtils.ts";
import { useRecipeFolderStore } from "../useRecipeFolderStore.ts";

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
  const rendered = renderHook(() => useRecipeFolderStore(), { wrapper: makeWrapper(doc) });
  await flushAsyncEffects();
  return rendered;
}

/** Pantry > Baking (Cake). */
function seed(result: { current: ReturnType<typeof useRecipeFolderStore> }) {
  let pantryId: ReturnType<typeof result.current.createFolder>["id"] | undefined;
  let bakingId: ReturnType<typeof result.current.createFolder>["id"] | undefined;
  act(() => {
    pantryId = result.current.createFolder("Pantry").id;
    bakingId = result.current.createFolder("Baking", pantryId).id;
  });
  if (pantryId === undefined || bakingId === undefined) throw new Error("folders not created");
  createRecipe(doc, { title: "Cake", description: "v1", parent_folder_id: bakingId });
  return { pantryId, bakingId };
}

describe("useRecipeFolderStore — deleteFolders", () => {
  it("removes the folders from the list and moves their recipes up", async () => {
    const { result } = await renderStore();
    const { pantryId, bakingId } = seed(result);

    let counts: { folders: number; recipes: number } | undefined;
    act(() => {
      counts = result.current.deleteFolders([bakingId], { kind: "move", to: { kind: "parent" } });
    });

    expect(counts).toEqual({ folders: 1, recipes: 0 });
    expect(result.current.flatFolders.map((f) => f.name)).toEqual(["Pantry"]);
    expect(getRecipes(doc)[0]?.parent_folder_id).toBe(pantryId);
  });

  it("can delete everything inside", async () => {
    const { result } = await renderStore();
    const { pantryId } = seed(result);

    act(() => {
      result.current.deleteFolders([pantryId], { kind: "delete" });
    });

    expect(result.current.flatFolders).toEqual([]);
    expect(getRecipes(doc)).toEqual([]);
  });

  it.each([
    ["move", { kind: "move", to: { kind: "root" } } as const],
    ["delete", { kind: "delete" } as const],
  ])(
    "is one undo step that restores folders and recipes when contents are %s",
    async (_n, contents) => {
      const { result } = await renderStore();
      const { pantryId, bakingId } = seed(result);
      const undoManager = createBookUndoManager(doc);
      undoManager.stopCapturing();

      act(() => {
        result.current.deleteFolders([pantryId], contents);
      });
      expect(result.current.flatFolders.map((f) => f.name)).not.toContain("Pantry");

      act(() => undoManager.undo());

      expect(result.current.flatFolders.map((f) => f.name).sort()).toEqual(["Baking", "Pantry"]);
      expect(result.current.flatFolders.find((f) => f.id === bakingId)?.parent_folder_id).toBe(
        pantryId,
      );
      expect(getRecipes(doc).map((r) => r.parent_folder_id)).toEqual([bakingId]);
      undoManager.destroy();
    },
  );
});

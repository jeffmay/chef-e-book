import { beforeEach, describe, expect, it } from "vitest";
import * as Y from "yjs";
import { fixedId } from "../../types/ids.ts";
import { RecipeFolderId } from "../../types/recipeFolder.ts";
import {
  countFolderContents,
  deleteRecipeFolders,
  folderDescendantIds,
} from "../recipeFolderDeletion.ts";
import { createRecipeFolder, getRecipeFoldersFlat } from "../recipeFolderStore.ts";
import { createRecipe, getRecipes } from "../recipeStore.ts";

let doc: Y.Doc;

beforeEach(() => {
  doc = new Y.Doc();
});

/**
 * Pantry
 * ├─ Baking        (Cake, Bread)
 * │  └─ Cookies    (Shortbread)
 * └─ Soups         (Stew)
 * Dinner           (Pasta)
 * Loose            (a recipe at the top level)
 */
function seed() {
  const pantry = createRecipeFolder(doc, "Pantry");
  const baking = createRecipeFolder(doc, "Baking", pantry.id);
  const cookies = createRecipeFolder(doc, "Cookies", baking.id);
  const soups = createRecipeFolder(doc, "Soups", pantry.id);
  const dinner = createRecipeFolder(doc, "Dinner");
  const put = (title: string, parent_folder_id?: RecipeFolderId) =>
    createRecipe(doc, {
      title,
      description: "v1",
      ...(parent_folder_id !== undefined && { parent_folder_id }),
    });
  put("Cake", baking.id);
  put("Bread", baking.id);
  put("Shortbread", cookies.id);
  put("Stew", soups.id);
  put("Pasta", dinner.id);
  put("Loose");
  return { pantry, baking, cookies, soups, dinner };
}

function folderParents(): Record<string, RecipeFolderId | undefined> {
  return Object.fromEntries(getRecipeFoldersFlat(doc).map((f) => [f.name, f.parent_folder_id]));
}

function recipeParents(): Record<string, RecipeFolderId | undefined> {
  return Object.fromEntries(getRecipes(doc).map((r) => [r.title, r.parent_folder_id]));
}

describe("folderDescendantIds", () => {
  it("returns the ids with every folder nested beneath them", () => {
    const { pantry, baking, cookies, soups } = seed();
    expect(folderDescendantIds(getRecipeFoldersFlat(doc), [pantry.id])).toEqual(
      new Set([pantry.id, baking.id, cookies.id, soups.id]),
    );
  });

  it("keeps a leaf alone and survives a parent loop", () => {
    const a = fixedId(RecipeFolderId, "a");
    const b = fixedId(RecipeFolderId, "b");
    const loop = [
      { id: a, parent_folder_id: b },
      { id: b, parent_folder_id: a },
    ];
    expect(folderDescendantIds(loop, [a])).toEqual(new Set([a, b]));
    const { cookies } = seed();
    expect(folderDescendantIds(getRecipeFoldersFlat(doc), [cookies.id])).toEqual(
      new Set([cookies.id]),
    );
  });
});

describe("countFolderContents", () => {
  it("counts what would move: direct children that stay", () => {
    const { baking } = seed();
    expect(
      countFolderContents(getRecipeFoldersFlat(doc), getRecipes(doc), [baking.id], "move"),
    ).toEqual({ subfolders: 1, recipes: 2 });
  });

  it("counts what would be deleted: everything beneath", () => {
    const { pantry } = seed();
    expect(
      countFolderContents(getRecipeFoldersFlat(doc), getRecipes(doc), [pantry.id], "delete"),
    ).toEqual({ subfolders: 3, recipes: 4 });
  });

  it("does not count a chosen folder as a subfolder of another chosen folder", () => {
    const { pantry, baking } = seed();
    expect(
      countFolderContents(
        getRecipeFoldersFlat(doc),
        getRecipes(doc),
        [pantry.id, baking.id],
        "move",
      ),
    ).toEqual({ subfolders: 2, recipes: 2 });
  });

  it("is zero for an empty folder", () => {
    const empty = createRecipeFolder(doc, "Empty");
    expect(
      countFolderContents(getRecipeFoldersFlat(doc), getRecipes(doc), [empty.id], "move"),
    ).toEqual({ subfolders: 0, recipes: 0 });
  });
});

describe("deleteRecipeFolders — move contents", () => {
  it("moves subfolders and recipes to the deleted folder's own parent", () => {
    const { pantry, baking, cookies } = seed();
    const result = deleteRecipeFolders(doc, [baking.id], { kind: "move", to: { kind: "parent" } });

    expect(result).toEqual({ folders: 1, recipes: 0 });
    expect(Object.keys(folderParents()).sort()).toEqual(["Cookies", "Dinner", "Pantry", "Soups"]);
    expect(folderParents()["Cookies"]).toBe(pantry.id);
    expect(recipeParents()["Cake"]).toBe(pantry.id);
    expect(recipeParents()["Bread"]).toBe(pantry.id);
    expect(recipeParents()["Shortbread"]).toBe(cookies.id);
    expect(getRecipes(doc)).toHaveLength(6);
  });

  it("moves a top-level folder's contents to the top level", () => {
    const { pantry } = seed();
    deleteRecipeFolders(doc, [pantry.id], { kind: "move", to: { kind: "parent" } });
    expect(folderParents()["Baking"]).toBeUndefined();
    expect(folderParents()["Soups"]).toBeUndefined();
  });

  it("moves to the nearest surviving ancestor when a chain is deleted together", () => {
    const { pantry, baking, cookies } = seed();
    deleteRecipeFolders(doc, [baking.id, cookies.id], { kind: "move", to: { kind: "parent" } });
    // Shortbread sat in Cookies -> Baking -> Pantry; both of those go.
    expect(recipeParents()["Shortbread"]).toBe(pantry.id);
    expect(recipeParents()["Cake"]).toBe(pantry.id);
  });

  it("moves to the top level when every ancestor is deleted", () => {
    const { pantry, baking, cookies } = seed();
    deleteRecipeFolders(doc, [pantry.id, baking.id, cookies.id], {
      kind: "move",
      to: { kind: "parent" },
    });
    expect(recipeParents()["Shortbread"]).toBeUndefined();
    expect(folderParents()["Soups"]).toBeUndefined();
  });

  it("can send everything to the top level instead", () => {
    const { baking } = seed();
    deleteRecipeFolders(doc, [baking.id], { kind: "move", to: { kind: "root" } });
    expect(recipeParents()["Cake"]).toBeUndefined();
    expect(folderParents()["Cookies"]).toBeUndefined();
  });

  it("can send everything to one chosen folder, from several deleted folders", () => {
    const { baking, soups, dinner } = seed();
    deleteRecipeFolders(doc, [baking.id, soups.id], {
      kind: "move",
      to: { kind: "folder", folder_id: dinner.id },
    });
    expect(recipeParents()["Cake"]).toBe(dinner.id);
    expect(recipeParents()["Stew"]).toBe(dinner.id);
    expect(folderParents()["Cookies"]).toBe(dinner.id);
  });

  it("falls back to the parent when the chosen destination is itself deleted", () => {
    const { pantry, baking, soups } = seed();
    deleteRecipeFolders(doc, [baking.id, soups.id], {
      kind: "move",
      to: { kind: "folder", folder_id: soups.id },
    });
    expect(recipeParents()["Cake"]).toBe(pantry.id);
    expect(recipeParents()["Stew"]).toBe(pantry.id);
  });

  it("falls back to the parent when the destination is a surviving subfolder that is itself moving", () => {
    const { pantry, baking, cookies } = seed();
    // Deleting Pantry moves Baking; Baking (or Cookies, below it) cannot be where Baking goes.
    deleteRecipeFolders(doc, [pantry.id], {
      kind: "move",
      to: { kind: "folder", folder_id: baking.id },
    });
    expect(folderParents()["Baking"]).toBeUndefined();
    deleteRecipeFolders(doc, [baking.id], {
      kind: "move",
      to: { kind: "folder", folder_id: cookies.id },
    });
    expect(folderParents()["Cookies"]).toBeUndefined();
    expect(recipeParents()["Cake"]).toBeUndefined();
  });

  it("falls back to the parent when the chosen destination does not exist", () => {
    const { pantry, baking } = seed();
    deleteRecipeFolders(doc, [baking.id], {
      kind: "move",
      to: { kind: "folder", folder_id: fixedId(RecipeFolderId, "ghost") },
    });
    expect(recipeParents()["Cake"]).toBe(pantry.id);
  });

  it("leaves unrelated folders and recipes alone, and keeps the moved ones' other fields", () => {
    const { baking } = seed();
    const before = getRecipes(doc).find((r) => r.title === "Cake");
    deleteRecipeFolders(doc, [baking.id], { kind: "move", to: { kind: "root" } });
    const after = getRecipes(doc).find((r) => r.title === "Cake");
    expect(after).toMatchObject({
      id: before?.id,
      title: "Cake",
      versions: before?.versions,
      updated_at: before?.updated_at,
    });
    expect(recipeParents()["Pasta"]).toBe(
      getRecipeFoldersFlat(doc).find((f) => f.name === "Dinner")?.id,
    );
    expect(recipeParents()["Loose"]).toBeUndefined();
  });
});

describe("deleteRecipeFolders — delete contents", () => {
  it("deletes the folder, everything nested beneath it, and the recipes in all of it", () => {
    const { pantry } = seed();
    const result = deleteRecipeFolders(doc, [pantry.id], { kind: "delete" });

    expect(result).toEqual({ folders: 4, recipes: 4 });
    expect(getRecipeFoldersFlat(doc).map((f) => f.name)).toEqual(["Dinner"]);
    expect(
      getRecipes(doc)
        .map((r) => r.title)
        .sort(),
    ).toEqual(["Loose", "Pasta"]);
  });

  it("deletes only the chosen subtree, leaving the parent and siblings", () => {
    const { baking } = seed();
    deleteRecipeFolders(doc, [baking.id], { kind: "delete" });
    expect(
      getRecipeFoldersFlat(doc)
        .map((f) => f.name)
        .sort(),
    ).toEqual(["Dinner", "Pantry", "Soups"]);
    expect(
      getRecipes(doc)
        .map((r) => r.title)
        .sort(),
    ).toEqual(["Loose", "Pasta", "Stew"]);
  });
});

describe("deleteRecipeFolders — general", () => {
  it("does nothing for an empty list or unknown ids", () => {
    seed();
    expect(deleteRecipeFolders(doc, [], { kind: "delete" })).toEqual({ folders: 0, recipes: 0 });
    expect(
      deleteRecipeFolders(doc, [fixedId(RecipeFolderId, "ghost")], { kind: "delete" }),
    ).toEqual({ folders: 0, recipes: 0 });
    expect(getRecipeFoldersFlat(doc)).toHaveLength(5);
    expect(getRecipes(doc)).toHaveLength(6);
  });

  it("deletes an empty folder", () => {
    const empty = createRecipeFolder(doc, "Empty");
    expect(deleteRecipeFolders(doc, [empty.id], { kind: "move", to: { kind: "parent" } })).toEqual({
      folders: 1,
      recipes: 0,
    });
    expect(getRecipeFoldersFlat(doc)).toEqual([]);
  });

  it.each([
    ["move", { kind: "move", to: { kind: "parent" } } as const],
    ["delete", { kind: "delete" } as const],
  ])("is a single transaction when contents are %s", (_name, contents) => {
    const { pantry } = seed();
    let transactions = 0;
    doc.on("afterTransaction", () => (transactions += 1));
    deleteRecipeFolders(doc, [pantry.id], contents);
    expect(transactions).toBe(1);
  });
});

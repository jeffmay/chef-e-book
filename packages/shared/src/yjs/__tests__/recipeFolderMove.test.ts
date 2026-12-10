import { beforeEach, describe, expect, it, vi } from "vitest";
import * as Y from "yjs";
import { fixedId } from "../../types/ids.ts";
import { RecipeId } from "../../types/recipe.ts";
import { type RecipeFolder, RecipeFolderId } from "../../types/recipeFolder.ts";
import { findIncompleteFolders, moveRecipesAndFolders } from "../recipeFolderMove.ts";
import {
  createRecipeFolder,
  getRecipeFoldersFlat,
  getRecipeFolderYmap,
  putRecipeFolder,
} from "../recipeFolderStore.ts";
import { createRecipe, getRecipes } from "../recipeStore.ts";
import { createBookUndoManager } from "../undo.ts";

let doc: Y.Doc;

beforeEach(() => {
  doc = new Y.Doc();
});

/**
 * Pantry
 * └─ Baking        (Cake, Bread)
 *    └─ Cookies    (Shortbread)
 * Dinner
 * (Loose, at the top level)
 */
function seed() {
  const pantry = createRecipeFolder(doc, "Pantry");
  const baking = createRecipeFolder(doc, "Baking", pantry.id);
  const cookies = createRecipeFolder(doc, "Cookies", baking.id);
  const dinner = createRecipeFolder(doc, "Dinner");
  const put = (title: string, parent_folder_id?: RecipeFolderId) =>
    createRecipe(doc, {
      title,
      description: "v1",
      ...(parent_folder_id !== undefined && { parent_folder_id }),
    });
  const cake = put("Cake", baking.id);
  const bread = put("Bread", baking.id);
  const shortbread = put("Shortbread", cookies.id);
  const loose = put("Loose");
  return { pantry, baking, cookies, dinner, cake, bread, shortbread, loose };
}

/** Every folder and recipe as its path from the top level, so a whole tree compares at once. */
function tree(): string[] {
  const folders = new Map(getRecipeFoldersFlat(doc).map((f) => [f.id, f]));
  const path = (id: RecipeFolderId | undefined): string => {
    if (id === undefined) return "";
    const folder = folders.get(id);
    if (folder === undefined) throw new Error(`Dangling folder ${id}`);
    return `${path(folder.parent_folder_id)}${folder.name}/`;
  };
  return [
    ...[...folders.values()].map((f) => path(f.id)),
    ...getRecipes(doc).map((r) => `${path(r.parent_folder_id)}${r.title}`),
  ].sort();
}

function folderNamed(name: string): Omit<RecipeFolder, "children">[] {
  return getRecipeFoldersFlat(doc).filter((f) => f.name === name);
}

describe("findIncompleteFolders", () => {
  it("names a selected folder with an unselected recipe or subfolder at any depth", () => {
    const { baking, cake, bread, cookies, dinner } = seed();
    const selection = {
      folder_ids: [baking.id, cookies.id],
      recipe_ids: [cake.id, bread.id],
      destination: dinner.id,
    };
    // Shortbread is unticked, so both the folder holding it and the one above are incomplete.
    expect(
      findIncompleteFolders(getRecipeFoldersFlat(doc), getRecipes(doc), selection).sort(),
    ).toEqual([baking.id, cookies.id].sort());
  });

  it("is empty when every child is selected too", () => {
    const { baking, cookies, cake, bread, shortbread, dinner } = seed();
    expect(
      findIncompleteFolders(getRecipeFoldersFlat(doc), getRecipes(doc), {
        folder_ids: [baking.id, cookies.id],
        recipe_ids: [cake.id, bread.id, shortbread.id],
        destination: dinner.id,
      }),
    ).toEqual([]);
  });

  it("is empty for a folder that is already in the destination", () => {
    const { baking, pantry } = seed();
    expect(
      findIncompleteFolders(getRecipeFoldersFlat(doc), getRecipes(doc), {
        folder_ids: [baking.id],
        recipe_ids: [],
        destination: pantry.id,
      }),
    ).toEqual([]);
  });
});

describe("moveRecipesAndFolders", () => {
  it("moves recipes to a folder and to the top level", () => {
    const { cake, loose, dinner } = seed();
    moveRecipesAndFolders(
      doc,
      { folder_ids: [], recipe_ids: [loose.id], destination: dinner.id },
      "move_to_parent",
    );
    moveRecipesAndFolders(
      doc,
      { folder_ids: [], recipe_ids: [cake.id], destination: undefined },
      "move_to_parent",
    );
    expect(tree()).toContain("Dinner/Loose");
    expect(tree()).toContain("Cake");
  });

  it("changes only the parent of what it moves", () => {
    const { cake, dinner } = seed();
    moveRecipesAndFolders(
      doc,
      { folder_ids: [], recipe_ids: [cake.id], destination: dinner.id },
      "move_to_parent",
    );
    expect(getRecipes(doc).find((r) => r.id === cake.id)).toEqual({
      ...cake,
      parent_folder_id: dinner.id,
    });
  });

  it.each(["move_to_parent", "clone_folders"] as const)(
    "moves a completely selected folder as it is (%s)",
    (orphans) => {
      const { baking, cookies, cake, bread, shortbread, dinner } = seed();
      moveRecipesAndFolders(
        doc,
        {
          folder_ids: [baking.id, cookies.id],
          recipe_ids: [cake.id, bread.id, shortbread.id],
          destination: dinner.id,
        },
        orphans,
      );
      expect(tree()).toEqual(
        [
          "Dinner/",
          "Dinner/Baking/",
          "Dinner/Baking/Bread",
          "Dinner/Baking/Cake",
          "Dinner/Baking/Cookies/",
          "Dinner/Baking/Cookies/Shortbread",
          "Loose",
          "Pantry/",
        ].sort(),
      );
      expect(folderNamed("Baking").map((f) => f.id)).toEqual([baking.id]);
    },
  );

  it("move_to_parent takes a folder away and moves what was not selected up", () => {
    const { baking, cake, dinner } = seed();
    moveRecipesAndFolders(
      doc,
      { folder_ids: [baking.id], recipe_ids: [cake.id], destination: dinner.id },
      "move_to_parent",
    );
    expect(tree()).toEqual(
      [
        "Dinner/",
        "Dinner/Baking/",
        "Dinner/Baking/Cake",
        "Loose",
        "Pantry/",
        "Pantry/Bread",
        "Pantry/Cookies/",
        "Pantry/Cookies/Shortbread",
      ].sort(),
    );
  });

  it("clone_folders leaves what was not selected and clones the folder for the rest", () => {
    const { baking, cake, dinner } = seed();
    moveRecipesAndFolders(
      doc,
      { folder_ids: [baking.id], recipe_ids: [cake.id], destination: dinner.id },
      "clone_folders",
    );
    expect(tree()).toEqual(
      [
        "Dinner/",
        "Dinner/Baking/",
        "Dinner/Baking/Cake",
        "Loose",
        "Pantry/",
        "Pantry/Baking/",
        "Pantry/Baking/Bread",
        "Pantry/Baking/Cookies/",
        "Pantry/Baking/Cookies/Shortbread",
      ].sort(),
    );
    // The original keeps its id, so anything pointing at it still finds what stayed.
    expect(folderNamed("Baking").find((f) => f.parent_folder_id !== dinner.id)?.id).toBe(baking.id);
  });

  describe("with a selected item below an unselected folder", () => {
    it("move_to_parent keeps it with the nearest selected folder", () => {
      const { pantry, shortbread, dinner } = seed();
      moveRecipesAndFolders(
        doc,
        { folder_ids: [pantry.id], recipe_ids: [shortbread.id], destination: dinner.id },
        "move_to_parent",
      );
      expect(tree()).toContain("Dinner/Pantry/Shortbread");
      expect(tree()).toContain("Baking/Cookies/");
      expect(tree()).toContain("Baking/Cake");
    });

    it("clone_folders recreates the folders down to it", () => {
      const { pantry, shortbread, dinner } = seed();
      moveRecipesAndFolders(
        doc,
        { folder_ids: [pantry.id], recipe_ids: [shortbread.id], destination: dinner.id },
        "clone_folders",
      );
      expect(tree()).toContain("Dinner/Pantry/Baking/Cookies/Shortbread");
      expect(tree()).toContain("Pantry/Baking/Cookies/");
      expect(tree()).toContain("Pantry/Baking/Cake");
      expect(tree()).not.toContain("Dinner/Pantry/Baking/Cake");
    });

    it("clone_folders moves a completely selected folder into the clones", () => {
      const { pantry, cookies, shortbread, dinner } = seed();
      moveRecipesAndFolders(
        doc,
        {
          folder_ids: [pantry.id, cookies.id],
          recipe_ids: [shortbread.id],
          destination: dinner.id,
        },
        "clone_folders",
      );
      expect(tree()).toContain("Dinner/Pantry/Baking/Cookies/Shortbread");
      expect(tree()).not.toContain("Pantry/Baking/Cookies/");
      expect(folderNamed("Cookies").map((f) => f.id)).toEqual([cookies.id]);
    });
  });

  it("clone_folders copies the folder's tags and sort order", () => {
    const { baking, dinner } = seed();
    putRecipeFolder(doc, { ...baking, tags: ["sweet"], sort_order: "alphabetical" });
    moveRecipesAndFolders(
      doc,
      { folder_ids: [baking.id], recipe_ids: [], destination: dinner.id },
      "clone_folders",
    );
    expect(folderNamed("Baking")).toHaveLength(2);
    for (const folder of folderNamed("Baking")) {
      expect(folder).toMatchObject({ tags: ["sweet"], sort_order: "alphabetical" });
    }
  });

  it.each(["move_to_parent", "clone_folders"] as const)(
    "leaves a folder already in the destination, and its contents, alone (%s)",
    (orphans) => {
      const { pantry, baking, cake } = seed();
      const before = tree();
      moveRecipesAndFolders(
        doc,
        { folder_ids: [baking.id], recipe_ids: [cake.id], destination: pantry.id },
        orphans,
      );
      expect(tree()).toEqual(before);
    },
  );

  it("is one transaction", () => {
    const { baking, cake, dinner } = seed();
    let updates = 0;
    doc.on("update", () => updates++);
    moveRecipesAndFolders(
      doc,
      { folder_ids: [baking.id], recipe_ids: [cake.id], destination: dinner.id },
      "clone_folders",
    );
    expect(updates).toBe(1);
  });

  it("refuses a destination that is selected, inside a selected folder, or missing", () => {
    const { baking, cookies } = seed();
    const before = tree();
    for (const destination of [baking.id, cookies.id, fixedId(RecipeFolderId, "gone")]) {
      expect(() =>
        moveRecipesAndFolders(
          doc,
          { folder_ids: [baking.id], recipe_ids: [], destination },
          "move_to_parent",
        ),
      ).toThrow("destination folder");
    }
    expect(tree()).toEqual(before);
  });

  it("skips ids the book no longer has, with a warning and nothing to undo", () => {
    const { dinner } = seed();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const undoManager = createBookUndoManager(doc);
    const before = tree();

    moveRecipesAndFolders(
      doc,
      {
        folder_ids: [fixedId(RecipeFolderId, "gone")],
        recipe_ids: [fixedId(RecipeId, "eaten")],
        destination: dinner.id,
      },
      "move_to_parent",
    );

    expect(warn).toHaveBeenCalledOnce();
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining(`${fixedId(RecipeFolderId, "gone")}, ${fixedId(RecipeId, "eaten")}`),
    );
    expect(tree()).toEqual(before);
    expect(undoManager.canUndo()).toBe(false);
    warn.mockRestore();
  });

  it("finishes on folders that point at each other", () => {
    const a = createRecipeFolder(doc, "A");
    const b = createRecipeFolder(doc, "B", a.id);
    putRecipeFolder(doc, { ...a, parent_folder_id: b.id });
    moveRecipesAndFolders(
      doc,
      { folder_ids: [a.id], recipe_ids: [], destination: undefined },
      "clone_folders",
    );
    expect(getRecipeFolderYmap(doc).size).toBeGreaterThanOrEqual(2);
  });
});

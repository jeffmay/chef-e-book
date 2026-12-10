import { beforeEach, describe, expect, it } from "vitest";
import * as Y from "yjs";
import { exportRecipes } from "../../export/exportFromDoc.ts";
import { fixedId } from "../../types/ids.ts";
import { type RecipeFolder, RecipeFolderId } from "../../types/recipeFolder.ts";
import { deleteRecipeFolders } from "../recipeFolderDeletion.ts";
import { moveRecipesAndFolders } from "../recipeFolderMove.ts";
import {
  breakFolderLoops,
  buildFolderTree,
  deleteRecipeFolder,
  getRecipeFolders,
  getRecipeFoldersFlat,
  putRecipeFolder,
  updateRecipeFolder,
} from "../recipeFolderStore.ts";
import { createRecipe, getRecipes } from "../recipeStore.ts";

const SOUPS = fixedId(RecipeFolderId, "soups");
const STEWS = fixedId(RecipeFolderId, "stews");
const BROTHS = fixedId(RecipeFolderId, "broths");
const DINNER = fixedId(RecipeFolderId, "dinner");

let doc: Y.Doc;

beforeEach(() => {
  doc = new Y.Doc();
});

function folder(
  id: RecipeFolderId,
  name: string,
  parent_folder_id?: RecipeFolderId,
): Omit<RecipeFolder, "children"> {
  return {
    id,
    name,
    tags: [],
    sort_order: "manual",
    ...(parent_folder_id !== undefined && { parent_folder_id }),
  };
}

function put(title: string, parent_folder_id: RecipeFolderId, target: Y.Doc = doc) {
  return createRecipe(target, { title, description: "v1", parent_folder_id });
}

/** The tree as paths from the top level; throws if a walk would not terminate. */
function paths(folders: RecipeFolder[], prefix = ""): string[] {
  return folders
    .flatMap((f) => [`${prefix}${f.name}/`, ...paths(f.children ?? [], `${prefix}${f.name}/`)])
    .sort();
}

const tree = (target: Y.Doc = doc) => paths(getRecipeFolders(target));

/**
 * Soups and Stews are each other's parent (as two devices moving one into the other would leave
 * them), and Broths sits inside Soups. Each holds a recipe.
 */
function seedLoop() {
  putRecipeFolder(doc, folder(SOUPS, "Soups", STEWS));
  putRecipeFolder(doc, folder(STEWS, "Stews", SOUPS));
  putRecipeFolder(doc, folder(BROTHS, "Broths", SOUPS));
  const minestrone = put("Minestrone", SOUPS);
  const goulash = put("Goulash", STEWS);
  const stock = put("Stock", BROTHS);
  return { minestrone, goulash, stock };
}

/** The raw stored parent, as opposed to what is shown. */
function storedParent(id: RecipeFolderId): unknown {
  const raw = doc.getMap("recipe_folders").get(id);
  if (typeof raw !== "object" || raw === null) throw new Error(`No folder ${id}`);
  return Object.entries(raw).find(([key]) => key === "parent_folder_id")?.[1];
}

describe("concurrent moves that form a loop", () => {
  it("keeps every folder and recipe listed, the same way on both devices", () => {
    putRecipeFolder(doc, folder(SOUPS, "Soups"));
    putRecipeFolder(doc, folder(STEWS, "Stews"));
    put("Minestrone", SOUPS);
    put("Goulash", STEWS);
    const other = new Y.Doc();
    Y.applyUpdate(other, Y.encodeStateAsUpdate(doc));

    const move = (target: Y.Doc, from: RecipeFolderId, destination: RecipeFolderId) =>
      moveRecipesAndFolders(
        target,
        { folder_ids: [from], recipe_ids: [], destination },
        "move_to_parent",
      );
    move(doc, SOUPS, STEWS);
    move(other, STEWS, SOUPS);
    Y.applyUpdate(doc, Y.encodeStateAsUpdate(other));
    Y.applyUpdate(other, Y.encodeStateAsUpdate(doc));

    for (const target of [doc, other]) {
      expect(tree(target)).toEqual(["Soups/", "Stews/"]);
      expect(
        getRecipes(target)
          .map((r) => r.title)
          .sort(),
      ).toEqual(["Goulash", "Minestrone"]);
    }
  });
});

describe("reading a looped book", () => {
  it("shows the folders in the loop at the top level, with what hangs off them inside", () => {
    seedLoop();
    expect(tree()).toEqual(["Soups/", "Soups/Broths/", "Stews/"]);
    const flat = getRecipeFoldersFlat(doc);
    const parentOf = new Map(flat.map((f) => [f.id, f.parent_folder_id]));
    expect(parentOf.get(SOUPS)).toBeUndefined();
    expect(parentOf.get(STEWS)).toBeUndefined();
    expect(parentOf.get(BROTHS)).toBe(SOUPS);
  });

  it.each([
    ["before", [BROTHS, SOUPS, STEWS]],
    ["after", [SOUPS, STEWS, BROTHS]],
  ])("keeps a folder hanging off a loop inside it when listed %s the loop", (_, order) => {
    const loop = [
      folder(SOUPS, "Soups", STEWS),
      folder(STEWS, "Stews", SOUPS),
      folder(BROTHS, "Broths", SOUPS),
    ];
    const listed = order.flatMap((id) => loop.filter((f) => f.id === id));
    expect(breakFolderLoops(listed).filter((f) => f.parent_folder_id !== undefined)).toEqual([
      folder(BROTHS, "Broths", SOUPS),
    ]);
  });

  it("does not write to the document", () => {
    seedLoop();
    let updates = 0;
    doc.on("update", () => updates++);
    getRecipeFolders(doc);
    getRecipeFoldersFlat(doc);
    exportRecipes(
      doc,
      getRecipes(doc).map((r) => r.id),
    );
    expect(updates).toBe(0);
    expect(storedParent(SOUPS)).toBe(STEWS);
    expect(storedParent(STEWS)).toBe(SOUPS);
  });

  it("handles a longer loop and a folder that is its own parent", () => {
    const flat = [
      folder(SOUPS, "Soups", STEWS),
      folder(STEWS, "Stews", BROTHS),
      folder(BROTHS, "Broths", SOUPS),
      folder(DINNER, "Dinner", DINNER),
    ];
    const expected = ["Broths/", "Dinner/", "Soups/", "Stews/"];
    expect(paths(buildFolderTree(flat))).toEqual(expected);
    expect(paths(buildFolderTree([...flat].reverse()))).toEqual(expected);
  });

  it("leaves a list with no loop as it was", () => {
    const flat = [
      folder(SOUPS, "Soups"),
      folder(STEWS, "Stews", SOUPS),
      folder(BROTHS, "Broths", DINNER), // The parent is missing, which is not a loop.
    ];
    expect(breakFolderLoops(flat)).toEqual(flat);
  });

  it("exports the folders without the loop", () => {
    const { minestrone, goulash, stock } = seedLoop();
    const bundle = exportRecipes(doc, [minestrone.id, goulash.id, stock.id]);
    expect(paths(buildFolderTree(bundle.recipe_folders))).toEqual([
      "Soups/",
      "Soups/Broths/",
      "Stews/",
    ]);
    expect(bundle.recipes).toHaveLength(3);
    expect(bundle.missing_references).toEqual([]);
  });
});

describe("editing a looped book", () => {
  it("renaming one folder does not pull the other inside it", () => {
    seedLoop();
    const soups = getRecipeFoldersFlat(doc).find((f) => f.id === SOUPS);
    if (soups === undefined) throw new Error("Soups is missing");
    updateRecipeFolder(doc, { ...soups, name: "Potages" });
    expect(tree()).toEqual(["Potages/", "Potages/Broths/", "Stews/"]);
    expect(storedParent(STEWS)).toBeUndefined();
  });

  it("moving one folder leaves the other at the top level", () => {
    seedLoop();
    putRecipeFolder(doc, folder(DINNER, "Dinner"));
    moveRecipesAndFolders(
      doc,
      { folder_ids: [SOUPS], recipe_ids: [], destination: DINNER },
      "move_to_parent",
    );
    // Broths was not ticked, so it stays behind at the level Soups left.
    expect(tree()).toEqual(["Broths/", "Dinner/", "Dinner/Soups/", "Stews/"]);
  });

  it("can move one folder of the loop into the other", () => {
    seedLoop();
    moveRecipesAndFolders(
      doc,
      { folder_ids: [STEWS], recipe_ids: [], destination: SOUPS },
      "move_to_parent",
    );
    expect(tree()).toEqual(["Soups/", "Soups/Broths/", "Soups/Stews/"]);
  });

  it("deleting one folder and its contents leaves the other and its recipe", () => {
    seedLoop();
    expect(deleteRecipeFolders(doc, [SOUPS], { kind: "delete" })).toEqual({
      folders: 2,
      recipes: 2,
    });
    expect(tree()).toEqual(["Stews/"]);
    expect(storedParent(STEWS)).toBeUndefined();
    expect(getRecipes(doc).map((r) => r.title)).toEqual(["Goulash"]);
  });

  it("deleting one folder leaves no pointer to it in the other", () => {
    seedLoop();
    deleteRecipeFolders(doc, [SOUPS], { kind: "move", to: { kind: "parent" } });
    expect(tree()).toEqual(["Broths/", "Stews/"]);
    expect(storedParent(STEWS)).toBeUndefined();

    doc = new Y.Doc();
    seedLoop();
    deleteRecipeFolder(doc, STEWS);
    expect(storedParent(SOUPS)).toBeUndefined();
  });
});

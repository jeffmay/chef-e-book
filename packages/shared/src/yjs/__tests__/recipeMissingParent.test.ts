import { beforeEach, describe, expect, it } from "vitest";
import * as Y from "yjs";
import { exportRecipes } from "../../export/exportFromDoc.ts";
import { importBundle } from "../../import/applyImport.ts";
import { makeBundle, makeOptions } from "../../import/__tests__/importFixtures.ts";
import { fixedId } from "../../types/ids.ts";
import { type RecipeFolder, RecipeFolderId } from "../../types/recipeFolder.ts";
import { countFolderContents, deleteRecipeFolders } from "../recipeFolderDeletion.ts";
import { moveRecipesAndFolders } from "../recipeFolderMove.ts";
import {
  buildFolderTree,
  deleteRecipeFolder,
  getRecipeFolders,
  getRecipeFoldersFlat,
  putRecipeFolder,
  updateRecipeFolder,
} from "../recipeFolderStore.ts";
import { createRecipe, getRecipes } from "../recipeStore.ts";
import { getBookUndoScope } from "../undo.ts";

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

/** The tree as paths from the top level. */
function paths(folders: RecipeFolder[], prefix = ""): string[] {
  return folders
    .flatMap((f) => [`${prefix}${f.name}/`, ...paths(f.children ?? [], `${prefix}${f.name}/`)])
    .sort();
}

const tree = (target: Y.Doc = doc) => paths(getRecipeFolders(target));

const parentOf = (id: RecipeFolderId, target: Y.Doc = doc) => {
  const found = getRecipeFoldersFlat(target).find((f) => f.id === id);
  if (found === undefined) throw new Error(`No folder ${id}`);
  return found.parent_folder_id;
};

/** The raw stored parent, as opposed to what is shown. */
function storedParent(id: RecipeFolderId): unknown {
  const raw = doc.getMap("recipe_folders").get(id);
  if (typeof raw !== "object" || raw === null) throw new Error(`No folder ${id}`);
  return Object.entries(raw).find(([key]) => key === "parent_folder_id")?.[1];
}

/**
 * Stews names Soups, which the book does not have (deleted on one device while another moved Stews
 * into it). Broths sits inside Stews.
 */
function seedOrphan() {
  putRecipeFolder(doc, folder(STEWS, "Stews", SOUPS));
  putRecipeFolder(doc, folder(BROTHS, "Broths", STEWS));
}

function stews() {
  const found = getRecipeFoldersFlat(doc).find((f) => f.id === STEWS);
  if (found === undefined) throw new Error("Stews is missing");
  return found;
}

describe("a folder deleted on one device while another moves a folder into it", () => {
  it("shows the moved folder at the top level on both devices", () => {
    putRecipeFolder(doc, folder(SOUPS, "Soups"));
    putRecipeFolder(doc, folder(STEWS, "Stews"));
    const other = new Y.Doc();
    Y.applyUpdate(other, Y.encodeStateAsUpdate(doc));

    deleteRecipeFolders(doc, [SOUPS], { kind: "delete" });
    moveRecipesAndFolders(
      other,
      { folder_ids: [STEWS], recipe_ids: [], destination: SOUPS },
      "move_to_parent",
    );
    Y.applyUpdate(doc, Y.encodeStateAsUpdate(other));
    Y.applyUpdate(other, Y.encodeStateAsUpdate(doc));

    for (const target of [doc, other]) {
      expect(tree(target)).toEqual(["Stews/"]);
      expect(parentOf(STEWS, target)).toBeUndefined();
    }
  });
});

describe("reading a folder whose parent is missing", () => {
  it("gives no parent, keeping what is inside it", () => {
    seedOrphan();
    expect(tree()).toEqual(["Stews/", "Stews/Broths/"]);
    expect(parentOf(STEWS)).toBeUndefined();
    expect(parentOf(BROTHS)).toBe(STEWS);
  });

  it("gives no parent in a tree built from any list", () => {
    const [root] = buildFolderTree([folder(STEWS, "Stews", SOUPS)]);
    expect(root).toEqual({ ...folder(STEWS, "Stews"), children: [] });
  });

  it("does not write to the document, so the parent coming back takes the folder with it", () => {
    seedOrphan();
    let updates = 0;
    doc.on("update", () => updates++);
    getRecipeFolders(doc);
    getRecipeFoldersFlat(doc);
    expect(updates).toBe(0);
    expect(storedParent(STEWS)).toBe(SOUPS);

    putRecipeFolder(doc, folder(SOUPS, "Soups"));
    expect(tree()).toEqual(["Soups/", "Soups/Stews/", "Soups/Stews/Broths/"]);
  });

  it("treats a parent this build cannot read as missing", () => {
    seedOrphan();
    doc.getMap("recipe_folders").set(SOUPS, { name: "Soups" });
    expect(parentOf(STEWS)).toBeUndefined();
  });
});

describe("editing a book with a folder whose parent is missing", () => {
  it.each([
    ["renaming it", () => updateRecipeFolder(doc, { ...stews(), name: "Ragouts" })],
    [
      "renaming another folder",
      () => updateRecipeFolder(doc, { ...folder(DINNER, "Supper"), children: [] }),
    ],
    ["deleting another folder", () => deleteRecipeFolder(doc, DINNER)],
    [
      "deleting another folder and its contents",
      () => deleteRecipeFolders(doc, [DINNER], { kind: "delete" }),
    ],
    [
      "moving another folder",
      () =>
        moveRecipesAndFolders(
          doc,
          { folder_ids: [BROTHS], recipe_ids: [], destination: DINNER },
          "move_to_parent",
        ),
    ],
  ])("stores it at the top level when %s", (_, edit) => {
    seedOrphan();
    putRecipeFolder(doc, folder(DINNER, "Dinner"));
    edit();
    expect(storedParent(STEWS)).toBeUndefined();
  });

  it("takes the edit and the repair back in one undo", () => {
    seedOrphan();
    const undoManager = new Y.UndoManager(getBookUndoScope(doc));
    updateRecipeFolder(doc, { ...stews(), name: "Ragouts" });
    undoManager.undo();
    expect(storedParent(STEWS)).toBe(SOUPS);
    expect(tree()).toEqual(["Stews/", "Stews/Broths/"]);
  });

  it("moves into a folder like any top-level folder", () => {
    seedOrphan();
    putRecipeFolder(doc, folder(DINNER, "Dinner"));
    moveRecipesAndFolders(
      doc,
      { folder_ids: [STEWS, BROTHS], recipe_ids: [], destination: DINNER },
      "move_to_parent",
    );
    expect(tree()).toEqual(["Dinner/", "Dinner/Stews/", "Dinner/Stews/Broths/"]);
  });

  it("moves what is left behind to the top level when it is moved without its contents", () => {
    seedOrphan();
    putRecipeFolder(doc, folder(DINNER, "Dinner"));
    moveRecipesAndFolders(
      doc,
      { folder_ids: [STEWS], recipe_ids: [], destination: DINNER },
      "move_to_parent",
    );
    expect(tree()).toEqual(["Broths/", "Dinner/", "Dinner/Stews/"]);
  });

  it("moves its contents to the top level when deleted in favour of its own parent", () => {
    seedOrphan();
    const stock = createRecipe(doc, {
      title: "Stock",
      description: "v1",
      parent_folder_id: STEWS,
    });
    deleteRecipeFolders(doc, [STEWS], { kind: "move", to: { kind: "parent" } });
    expect(storedParent(BROTHS)).toBeUndefined();
    expect(getRecipes(doc).find((r) => r.id === stock.id)?.parent_folder_id).toBeUndefined();
  });

  it("is not counted in, or removed with, another folder", () => {
    seedOrphan();
    putRecipeFolder(doc, folder(DINNER, "Dinner"));
    expect(countFolderContents(getRecipeFoldersFlat(doc), [], [DINNER], "delete")).toEqual({
      subfolders: 0,
      recipes: 0,
    });
    deleteRecipeFolders(doc, [DINNER], { kind: "delete" });
    expect(tree()).toEqual(["Stews/", "Stews/Broths/"]);
  });
});

describe("exporting and importing a folder whose parent is missing", () => {
  it("exports it at the top level with nothing reported missing", () => {
    seedOrphan();
    const stock = createRecipe(doc, {
      title: "Stock",
      description: "v1",
      parent_folder_id: STEWS,
    });
    const bundle = exportRecipes(doc, [stock.id]);
    expect(bundle.recipe_folders.map((f) => [f.name, f.parent_folder_id])).toEqual([
      ["Stews", undefined],
    ]);
    expect(bundle.missing_references).toEqual([]);
  });

  it("merges an imported top-level folder of the same name into it", () => {
    seedOrphan();
    const incoming = fixedId(RecipeFolderId, "incoming");
    const plan = importBundle(
      doc,
      makeBundle({ recipe_folders: [folder(incoming, "Stews")] }),
      makeOptions(),
    );
    expect(plan.folders_to_create).toEqual([]);
    expect(tree()).toEqual(["Stews/", "Stews/Broths/"]);
  });

  it("can import the missing parent's id into it without making a loop", () => {
    seedOrphan();
    importBundle(
      doc,
      makeBundle({ recipe_folders: [folder(SOUPS, "Soups")] }),
      makeOptions({ target_folder_id: STEWS }),
    );
    expect(tree()).toEqual(["Stews/", "Stews/Broths/", "Stews/Soups/"]);
  });
});

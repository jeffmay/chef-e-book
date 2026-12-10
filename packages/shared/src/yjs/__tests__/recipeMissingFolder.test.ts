import { beforeEach, describe, expect, it } from "vitest";
import * as Y from "yjs";
import { exportRecipes } from "../../export/exportFromDoc.ts";
import { planImportIntoDoc } from "../../import/applyImport.ts";
import { assertNotValidationError } from "../../assertions/index.ts";
import { fixedId } from "../../types/ids.ts";
import { type RecipeFolder, RecipeFolderId } from "../../types/recipeFolder.ts";
import { countFolderContents, deleteRecipeFolders } from "../recipeFolderDeletion.ts";
import { moveRecipesAndFolders } from "../recipeFolderMove.ts";
import { getRecipeFoldersFlat, putRecipeFolder } from "../recipeFolderStore.ts";
import { createRecipe, deleteRecipeVersions, getRecipe, getRecipes } from "../recipeStore.ts";

const SOUPS = fixedId(RecipeFolderId, "soups");
const DINNER = fixedId(RecipeFolderId, "dinner");

let doc: Y.Doc;

beforeEach(() => {
  doc = new Y.Doc();
});

function folder(id: RecipeFolderId, name: string): Omit<RecipeFolder, "children"> {
  return { id, name, tags: [], sort_order: "manual" };
}

function put(title: string, parent_folder_id: RecipeFolderId | undefined, target: Y.Doc = doc) {
  return createRecipe(target, {
    title,
    description: "v1",
    ...(parent_folder_id !== undefined && { parent_folder_id }),
  });
}

/** A recipe that names a folder the book does not have. */
function seedOrphan() {
  return put("Minestrone", SOUPS);
}

/** The raw stored parent, as opposed to what is shown. */
function storedParent(id: string, target: Y.Doc = doc): unknown {
  const raw = target.getMap("recipes").get(id);
  if (typeof raw !== "object" || raw === null) throw new Error(`No recipe ${id}`);
  return Object.entries(raw).find(([key]) => key === "parent_folder_id")?.[1];
}

const parents = (target: Y.Doc = doc) =>
  getRecipes(target)
    .map((r) => [r.title, r.parent_folder_id] as const)
    .sort(([a], [b]) => a.localeCompare(b));

describe("a folder deleted on one device while another puts recipes in it", () => {
  it("shows those recipes at the top level on both devices", () => {
    putRecipeFolder(doc, folder(SOUPS, "Soups"));
    const goulash = put("Goulash", undefined);
    const other = new Y.Doc();
    Y.applyUpdate(other, Y.encodeStateAsUpdate(doc));

    deleteRecipeFolders(doc, [SOUPS], { kind: "delete" });
    moveRecipesAndFolders(
      other,
      { folder_ids: [], recipe_ids: [goulash.id], destination: SOUPS },
      "move_to_parent",
    );
    put("Minestrone", SOUPS, other);
    Y.applyUpdate(doc, Y.encodeStateAsUpdate(other));
    Y.applyUpdate(other, Y.encodeStateAsUpdate(doc));

    for (const target of [doc, other]) {
      expect(getRecipeFoldersFlat(target)).toEqual([]);
      expect(parents(target)).toEqual([
        ["Goulash", undefined],
        ["Minestrone", undefined],
      ]);
    }
  });
});

describe("reading a recipe whose folder is missing", () => {
  it("gives no folder, from the list or on its own", () => {
    const { id } = seedOrphan();
    expect(getRecipes(doc)[0]?.parent_folder_id).toBeUndefined();
    const recipe = getRecipe(doc, id);
    assertNotValidationError(recipe);
    expect(recipe.parent_folder_id).toBeUndefined();
  });

  it("keeps the folder of a recipe whose folder is there", () => {
    putRecipeFolder(doc, folder(SOUPS, "Soups"));
    const { id } = seedOrphan();
    expect(getRecipes(doc)[0]?.parent_folder_id).toBe(SOUPS);
    const recipe = getRecipe(doc, id);
    assertNotValidationError(recipe);
    expect(recipe.parent_folder_id).toBe(SOUPS);
  });

  it("does not write to the document, so the folder coming back takes the recipe with it", () => {
    const { id } = seedOrphan();
    let updates = 0;
    doc.on("update", () => updates++);
    getRecipes(doc);
    getRecipe(doc, id);
    exportRecipes(doc, [id]);
    expect(updates).toBe(0);
    expect(storedParent(id)).toBe(SOUPS);

    putRecipeFolder(doc, folder(SOUPS, "Soups"));
    expect(getRecipes(doc)[0]?.parent_folder_id).toBe(SOUPS);
  });

  it("treats a folder this build cannot read as missing", () => {
    seedOrphan();
    doc.getMap("recipe_folders").set(SOUPS, { name: "Soups" });
    expect(getRecipes(doc)[0]?.parent_folder_id).toBeUndefined();
  });
});

describe("editing a recipe whose folder is missing", () => {
  it("stores it at the top level when the recipe is next written", () => {
    const recipe = seedOrphan();
    const version = recipe.versions[0];
    if (version === undefined) throw new Error("No version");
    deleteRecipeVersions(doc, [{ recipe_id: recipe.id, version_id: version.id }]);
    expect(storedParent(recipe.id)).toBeUndefined();
  });

  it("moves into a folder like any top-level recipe", () => {
    const recipe = seedOrphan();
    putRecipeFolder(doc, folder(DINNER, "Dinner"));
    moveRecipesAndFolders(
      doc,
      { folder_ids: [], recipe_ids: [recipe.id], destination: DINNER },
      "move_to_parent",
    );
    expect(storedParent(recipe.id)).toBe(DINNER);
  });

  it("is not counted in, or removed with, another folder", () => {
    const recipe = seedOrphan();
    putRecipeFolder(doc, folder(DINNER, "Dinner"));
    expect(
      countFolderContents(getRecipeFoldersFlat(doc), getRecipes(doc), [DINNER], "delete"),
    ).toEqual({ subfolders: 0, recipes: 0 });
    deleteRecipeFolders(doc, [DINNER], { kind: "delete" });
    expect(getRecipes(doc).map((r) => r.id)).toEqual([recipe.id]);
  });
});

describe("exporting and importing a recipe whose folder is missing", () => {
  it("exports it at the top level with nothing reported missing", () => {
    const { id } = seedOrphan();
    const bundle = exportRecipes(doc, [id]);
    expect(bundle.recipes[0]?.parent_folder_id).toBeUndefined();
    expect(bundle.recipe_folders).toEqual([]);
    expect(bundle.missing_references).toEqual([]);
  });

  it("matches an imported recipe of the same title at the top level", () => {
    const orphan = seedOrphan();
    const source = new Y.Doc();
    const incoming = put("Minestrone", undefined, source);
    const plan = planImportIntoDoc(doc, exportRecipes(source, [incoming.id]), {
      folder_mode: "retain",
      on_match: "merge_version",
      overwrite_kitchenware: false,
      source_label: "other book",
      now: 0,
    });
    expect(plan.recipes_to_create).toEqual([]);
    expect(plan.rows).toContainEqual(
      expect.objectContaining({ entity: "recipe", recipe_match: "name" }),
    );
    expect(orphan.title).toBe("Minestrone");
  });
});

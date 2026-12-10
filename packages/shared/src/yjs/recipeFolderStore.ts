import { type } from "arktype";
import type * as Y from "yjs";
import { Companion } from "../types/companion.ts";
import { loadId, randomId } from "../types/ids.ts";
import type { RecipeFolder } from "../types/recipeFolder.ts";
import { RecipeFolderId, SortOrder } from "../types/recipeFolder.ts";
import type { ValidationError } from "./validation.ts";
import { isInvalid, isValid, validateByIdOrLog } from "./validation.ts";

const MAP_KEY = "recipe_folders";

export function getRecipeFolderYmap(doc: Y.Doc): Y.Map<unknown> {
  return doc.getMap(MAP_KEY);
}

// Stored format omits the `children` field — the tree is rebuilt from parent_folder_id
const StoredRecipeFolder = Companion(
  "StoredRecipeFolder",
  type({
    name: "string",
    "parent_folder_id?": RecipeFolderId.type,
    tags: "string[]",
    sort_order: SortOrder.type,
    "manual_order?": "string[]",
  }),
);
type StoredRecipeFolder = typeof StoredRecipeFolder.type.infer;

function toStored(folder: RecipeFolder): StoredRecipeFolder {
  return {
    name: folder.name,
    tags: folder.tags,
    sort_order: folder.sort_order,
    ...(folder.parent_folder_id !== undefined && { parent_folder_id: folder.parent_folder_id }),
    ...(folder.manual_order !== undefined && { manual_order: folder.manual_order }),
  };
}

function validateStored(
  id: RecipeFolderId,
  raw: unknown,
): Omit<RecipeFolder, "children"> | ValidationError {
  const result = validateByIdOrLog(StoredRecipeFolder, id, raw, { dataFrom: "localstorage" });
  if (isInvalid(result)) return result;
  return {
    id,
    name: result.name,
    tags: result.tags,
    sort_order: result.sort_order,
    ...(result.parent_folder_id !== undefined && { parent_folder_id: result.parent_folder_id }),
    ...(result.manual_order !== undefined && { manual_order: result.manual_order }),
  };
}

type FlatFolder = Omit<RecipeFolder, "children">;

/** Every folder exactly as stored, loops of parents included. */
function readStoredFolders(doc: Y.Doc): FlatFolder[] {
  const map = getRecipeFolderYmap(doc);
  const results: FlatFolder[] = [];
  map.forEach((value, id) => {
    const folder = validateStored(loadId(RecipeFolderId, id), value);
    if (isValid(folder)) results.push(folder);
  });
  return results.sort((a, b) => a.name.localeCompare(b.name));
}

/** Whether the book has a folder with this id that it can show. */
export function hasRecipeFolder(doc: Y.Doc, id: RecipeFolderId): boolean {
  const map = getRecipeFolderYmap(doc);
  return map.has(id) && isValid(validateStored(id, map.get(id)));
}

/** The folders that are their own ancestor. */
function foldersInLoops(folders: readonly FlatFolder[]): Set<RecipeFolderId> {
  const parentOf = new Map(folders.map((f) => [f.id, f.parent_folder_id]));
  const looped = new Set<RecipeFolderId>();
  // Shared by every walk, so each folder is walked once. A walk that runs into an earlier one adds
  // nothing: that walk already recorded any loop ahead, so this path only hangs off it.
  const visited = new Set<RecipeFolderId>();
  for (const { id } of folders) {
    const path: RecipeFolderId[] = [];
    let current: RecipeFolderId | undefined = id;
    while (current !== undefined && !visited.has(current)) {
      visited.add(current);
      path.push(current);
      current = parentOf.get(current);
    }
    // Stopping on a folder met during this same walk closes a loop, from there to the end.
    const start = current === undefined ? -1 : path.indexOf(current);
    if (start !== -1) for (const member of path.slice(start)) looped.add(member);
  }
  return looped;
}

function withoutParent({ parent_folder_id: _, ...folder }: Readonly<FlatFolder>): FlatFolder {
  return folder;
}

/**
 * Puts every folder that is in a loop of parents at the top level. Two devices can each move a
 * folder into the other, which is valid on each and a loop once merged, and nothing in a loop is
 * reachable from the top. All of its members are detached, so the result does not depend on the
 * order of the list and every device shows the same thing. Folders hanging off a loop stay inside
 * their parent.
 */
export function breakFolderLoops(flat: readonly FlatFolder[]): FlatFolder[] {
  const looped = foldersInLoops(flat);
  return flat.map((f) => (looped.has(f.id) ? withoutParent(f) : f));
}

/**
 * Returns a flat list of all folders (without the children array), with any loop of parents broken
 * (see {@link breakFolderLoops}). Nothing is written: the stored loop stays until a folder is next
 * edited.
 */
export function getRecipeFoldersFlat(doc: Y.Doc): FlatFolder[] {
  return breakFolderLoops(readStoredFolders(doc));
}

/**
 * Stores what {@link getRecipeFoldersFlat} shows for the folders in a loop. Every edit or removal
 * of a folder calls this first, in the same transaction: otherwise changing one folder of a loop
 * would put the others back inside it.
 */
export function repairFolderLoops(doc: Y.Doc): void {
  const stored = readStoredFolders(doc);
  const looped = foldersInLoops(stored);
  doc.transact(() => {
    for (const folder of stored) {
      if (looped.has(folder.id)) putRecipeFolder(doc, withoutParent(folder));
    }
  });
}

/**
 * Builds the folder hierarchy from a flat list. Returns root-level folders. It takes any list, so it
 * breaks loops itself; one from {@link getRecipeFoldersFlat} has none left, so nothing changes.
 */
export function buildFolderTree(flat: FlatFolder[]): RecipeFolder[] {
  const byId = new Map<string, RecipeFolder>();
  for (const f of breakFolderLoops(flat)) {
    byId.set(f.id, { ...f, children: [] });
  }
  const roots: RecipeFolder[] = [];
  for (const folder of byId.values()) {
    if (folder.parent_folder_id !== undefined) {
      const parent = byId.get(folder.parent_folder_id);
      if (parent !== undefined) {
        (parent.children ??= []).push(folder);
        continue;
      }
    }
    roots.push(folder);
  }
  return roots;
}

/** Returns the full folder tree (root folders with nested children). */
export function getRecipeFolders(doc: Y.Doc): RecipeFolder[] {
  return buildFolderTree(getRecipeFoldersFlat(doc));
}

export function createRecipeFolder(
  doc: Y.Doc,
  name: string,
  parent_folder_id?: RecipeFolderId,
): RecipeFolder {
  const id = randomId(RecipeFolderId);
  const folder: RecipeFolder = {
    id,
    name,
    tags: [],
    sort_order: "manual",
    ...(parent_folder_id !== undefined && { parent_folder_id }),
  };
  getRecipeFolderYmap(doc).set(id, toStored(folder));
  return folder;
}

/** Writes a folder under its own id, creating it if need be (used by import). */
export function putRecipeFolder(doc: Y.Doc, folder: RecipeFolder): void {
  getRecipeFolderYmap(doc).set(folder.id, toStored(folder));
}

export function updateRecipeFolder(doc: Y.Doc, folder: RecipeFolder): void {
  const map = getRecipeFolderYmap(doc);
  if (!map.has(folder.id)) return;
  doc.transact(() => {
    repairFolderLoops(doc);
    map.set(folder.id, toStored(folder));
  });
}

export function deleteRecipeFolder(doc: Y.Doc, id: RecipeFolderId): void {
  doc.transact(() => {
    repairFolderLoops(doc);
    getRecipeFolderYmap(doc).delete(id);
  });
}

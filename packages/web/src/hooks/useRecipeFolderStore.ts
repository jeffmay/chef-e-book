import { useEffect, useState } from "react";
import {
  type RecipeFolder,
  type RecipeFolderId,
  createRecipeFolder,
  deleteRecipeFolder,
  deleteRecipeFolders,
  type FolderContents,
  getRecipeFolderYmap,
  getRecipeFolders,
  getRecipeFoldersFlat,
  type MoveSelection,
  moveRecipesAndFolders,
  type OrphanHandling,
  updateRecipeFolder,
} from "@recipe-book/shared";
import type { ReadonlyDeep } from "type-fest";
import { useBookDoc } from "../contexts/docContext.ts";

export interface RecipeFolderStore {
  folders: RecipeFolder[];
  flatFolders: Array<Omit<RecipeFolder, "children">>;
  createFolder: (name: string, parentId?: RecipeFolderId) => RecipeFolder;
  updateFolder: (folder: RecipeFolder) => void;
  deleteFolder: (id: RecipeFolderId) => void;
  /**
   * Deletes folders in one transaction (one undo step), moving or deleting what is inside them.
   * Returns how many folders and recipes were deleted.
   */
  deleteFolders: (
    ids: readonly RecipeFolderId[],
    contents: ReadonlyDeep<FolderContents>,
  ) => { folders: number; recipes: number };
  /** Moves folders and recipes to another folder in one transaction (one undo step). */
  moveItems: (selection: ReadonlyDeep<MoveSelection>, orphans: OrphanHandling) => void;
}

export function useRecipeFolderStore(): RecipeFolderStore {
  const { doc, whenSynced } = useBookDoc();
  const [folders, setFolders] = useState<RecipeFolder[]>(() => getRecipeFolders(doc));
  const [flatFolders, setFlatFolders] = useState(() => getRecipeFoldersFlat(doc));

  useEffect(() => {
    const map = getRecipeFolderYmap(doc);
    function update() {
      setFolders(getRecipeFolders(doc));
      setFlatFolders(getRecipeFoldersFlat(doc));
    }
    map.observe(update);
    whenSynced.then(() => {
      setFolders(getRecipeFolders(doc));
      setFlatFolders(getRecipeFoldersFlat(doc));
    });
    return () => map.unobserve(update);
  }, [doc, whenSynced]);

  return {
    folders,
    flatFolders,
    createFolder: (name, parentId) => createRecipeFolder(doc, name, parentId),
    updateFolder: (folder) => updateRecipeFolder(doc, folder),
    deleteFolder: (id) => deleteRecipeFolder(doc, id),
    deleteFolders: (ids, contents) => deleteRecipeFolders(doc, ids, contents),
    moveItems: (selection, orphans) => moveRecipesAndFolders(doc, selection, orphans),
  };
}

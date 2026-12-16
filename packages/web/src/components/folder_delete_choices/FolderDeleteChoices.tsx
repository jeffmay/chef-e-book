import {
  countFolderContents,
  folderDescendantIds,
  loadId,
  RecipeFolderId,
  type FolderContents,
  type Recipe,
  type RecipeFolder,
} from "@recipe-book/shared";
import { useId } from "react";
import type { ReadonlyDeep } from "type-fest";
import "./FolderDeleteChoices.css";

/** Where the contents of the deleted folders go. */
export type FolderDestination =
  { kind: "parent" } | { kind: "root" } | { kind: "folder"; folder_id: RecipeFolderId };

/** The user's answer to "what happens to what is inside?". */
export type FolderDeleteChoice =
  { mode: "move"; destination: FolderDestination } | { mode: "delete" };

/** Move what is inside to each deleted folder's own parent. */
export const DEFAULT_FOLDER_DELETE_CHOICE = {
  mode: "move",
  destination: { kind: "parent" },
} as const satisfies FolderDeleteChoice;

/** The choice in the form the store takes. */
export function folderContentsOf(choice: ReadonlyDeep<FolderDeleteChoice>): FolderContents {
  return choice.mode === "delete" ? { kind: "delete" } : { kind: "move", to: choice.destination };
}

const FOLDER_PREFIX = "folder:";

function destinationValue(destination: ReadonlyDeep<FolderDestination>): string {
  return destination.kind === "folder"
    ? `${FOLDER_PREFIX}${destination.folder_id}`
    : destination.kind;
}

function parseDestination(value: string): FolderDestination {
  if (value.startsWith(FOLDER_PREFIX)) {
    return { kind: "folder", folder_id: loadId(RecipeFolderId, value.slice(FOLDER_PREFIX.length)) };
  }
  return value === "root" ? { kind: "root" } : { kind: "parent" };
}

/** Folders a destination can be: the tree in order, without the deleted folders or what is under them. */
function destinationOptions(
  tree: ReadonlyDeep<RecipeFolder[]>,
  doomed: ReadonlySet<RecipeFolderId>,
): { id: RecipeFolderId; name: string; depth: number }[] {
  const options: { id: RecipeFolderId; name: string; depth: number }[] = [];
  function walk(folders: ReadonlyDeep<RecipeFolder[]>, depth: number): void {
    for (const folder of folders) {
      if (doomed.has(folder.id)) continue;
      options.push({ id: folder.id, name: folder.name, depth });
      walk(folder.children ?? [], depth + 1);
    }
  }
  walk(tree, 0);
  return options;
}

export type FolderDeleteChoicesProps = ReadonlyDeep<{
  /** The folders being deleted. */
  folderIds: readonly RecipeFolderId[];
  /** Every folder, flat, to find what is inside the ones being deleted. */
  flatFolders: readonly Omit<RecipeFolder, "children">[];
  /** The folder tree, to list the folders the contents can move to. */
  folderTree: readonly RecipeFolder[];
  /** The recipes that are staying in the picture (ones being deleted on their own are left out). */
  recipes: readonly Recipe[];
  /** The recipes being deleted on their own, so a folder holding only those is not called empty. */
  deletedRecipes: readonly Recipe[];
  value: FolderDeleteChoice;
  onChange: (value: FolderDeleteChoice) => void;
}>;

/**
 * The folder half of a delete confirmation: what is inside the folders, and a choice between
 * moving it to a new parent (default: each folder's own parent) or deleting it all. When nothing is
 * left to decide about (the folder is empty, or everything inside is ticked too) only a sentence is
 * shown.
 */
export function FolderDeleteChoices({
  folderIds,
  flatFolders,
  folderTree,
  recipes,
  deletedRecipes,
  value,
  onChange,
}: FolderDeleteChoicesProps) {
  const uid = useId();
  const moveId = `${uid}-move`;
  const deleteId = `${uid}-delete`;
  const destinationId = `${uid}-destination`;

  const everything = countFolderContents(flatFolders, recipes, folderIds, "delete");
  const doomed = folderDescendantIds(flatFolders, folderIds);
  if (everything.subfolders === 0 && everything.recipes === 0) {
    const chosen = new Set(folderIds);
    const isChosen = (id: RecipeFolderId | undefined) => id !== undefined && chosen.has(id);
    const selectedInside =
      flatFolders.some((f) => chosen.has(f.id) && isChosen(f.parent_folder_id)) ||
      deletedRecipes.some((r) => isChosen(r.parent_folder_id));
    const subject = folderIds.length !== 1 ? "these folders" : "this folder";
    return (
      <p className="folder-delete-choices-note">
        {selectedInside
          ? `Everything inside ${subject} is also selected, so it will be deleted.`
          : `${folderIds.length !== 1 ? "These folders are" : "This folder is"} empty.`}
      </p>
    );
  }

  const moving = countFolderContents(flatFolders, recipes, folderIds, "move");
  const removedRecipes = recipes.filter(
    (r) => r.parent_folder_id !== undefined && doomed.has(r.parent_folder_id),
  );
  const options = destinationOptions(folderTree, folderDescendantIds(flatFolders, folderIds));
  const subfolderWord = (n: number) => `subfolder${n !== 1 ? "s" : ""}`;
  const recipeWord = (n: number) => `recipe${n !== 1 ? "s" : ""}`;

  return (
    <fieldset className="folder-delete-choices-fieldset">
      <legend className="folder-delete-choices-legend">What is inside</legend>

      <div className="folder-delete-choices-choice">
        <input
          type="radio"
          id={moveId}
          name={`${uid}-mode`}
          checked={value.mode === "move"}
          onChange={() => onChange(DEFAULT_FOLDER_DELETE_CHOICE)}
        />
        <label htmlFor={moveId}>
          Move {moving.subfolders} {subfolderWord(moving.subfolders)} and {moving.recipes}{" "}
          {recipeWord(moving.recipes)} to
        </label>
        <select
          id={destinationId}
          className="folder-delete-choices-destination"
          aria-label="Move what is inside to"
          disabled={value.mode !== "move"}
          value={value.mode === "move" ? destinationValue(value.destination) : "parent"}
          onChange={(e) =>
            onChange({ mode: "move", destination: parseDestination(e.target.value) })
          }
        >
          <option value="parent">
            {folderIds.length !== 1 ? "Each folder's parent" : "Its parent"}
          </option>
          <option value="root">Recipes (top level)</option>
          {options.map((option) => (
            <option key={option.id} value={`${FOLDER_PREFIX}${option.id}`}>
              {`${"\u00a0\u00a0".repeat(option.depth)}${option.name}`}
            </option>
          ))}
        </select>
      </div>

      <div className="folder-delete-choices-choice">
        <input
          type="radio"
          id={deleteId}
          name={`${uid}-mode`}
          checked={value.mode === "delete"}
          onChange={() => onChange({ mode: "delete" })}
        />
        <label htmlFor={deleteId}>Delete everything inside</label>
      </div>

      {value.mode === "delete" && (
        <div className="folder-delete-choices-warning">
          <p className="folder-delete-choices-note">
            {everything.subfolders} {subfolderWord(everything.subfolders)} and {everything.recipes}{" "}
            {recipeWord(everything.recipes)} will be deleted
            {removedRecipes.length > 0 ? ":" : "."}
          </p>
          {removedRecipes.length > 0 && (
            <ul className="folder-delete-choices-list">
              {removedRecipes.map((recipe) => (
                <li key={recipe.id}>{recipe.title}</li>
              ))}
            </ul>
          )}
        </div>
      )}
    </fieldset>
  );
}

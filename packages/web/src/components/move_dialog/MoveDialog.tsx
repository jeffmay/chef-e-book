import {
  buildFolderTree,
  findIncompleteFolders,
  folderDescendantIds,
  type OrphanHandling,
  type Recipe,
  type RecipeFolder,
  type RecipeFolderId,
  type RecipeId,
} from "@recipe-book/shared";
import { useId, useState } from "react";
import type { ReadonlyDeep } from "type-fest";
import { Modal } from "../modal/Modal.tsx";
import { RecipeFolderSelector } from "../recipe_folder/RecipeFolderSelector.tsx";
import "./MoveDialog.css";

export type MoveDialogProps = ReadonlyDeep<{
  /** The ticked folders and recipes: at least one of the two is not empty. */
  folderIds: readonly RecipeFolderId[];
  recipeIds: readonly RecipeId[];
  /** Every folder, flat. */
  flatFolders: readonly Omit<RecipeFolder, "children">[];
  recipes: readonly Recipe[];
  onCreateFolder: (name: string, parentId?: RecipeFolderId) => RecipeFolder;
  onMove: (destination: RecipeFolderId | undefined, orphans: OrphanHandling) => void;
  onCancel: () => void;
}>;

/** "2 recipes", "1 folder", "2 recipes and 1 folder". */
function describeSelection(recipes: number, folders: number): string {
  const count = (n: number, noun: string) => (n > 0 ? [`${n} ${noun}${n !== 1 ? "s" : ""}`] : []);
  return [...count(recipes, "recipe"), ...count(folders, "folder")].join(" and ");
}

/**
 * Moving the ticked folders and recipes, in up to two steps: choose a folder, and then, only if a
 * folder would move without all of its contents, choose what happens to the rest.
 */
export function MoveDialog({
  folderIds,
  recipeIds,
  flatFolders,
  recipes,
  onCreateFolder,
  onMove,
  onCancel,
}: MoveDialogProps) {
  const uid = useId();
  const moveToParentId = `${uid}-move-to-parent`;
  const cloneFoldersId = `${uid}-clone-folders`;
  const [step, setStep] = useState<"destination" | "orphans">("destination");
  const [destination, setDestination] = useState<RecipeFolderId | undefined>(undefined);
  const [orphans, setOrphans] = useState<OrphanHandling>("move_to_parent");

  // Nothing can move into itself, so the ticked folders and everything in them are not offered.
  const unavailable = folderDescendantIds(flatFolders, folderIds);
  const available = flatFolders
    .filter((f) => !unavailable.has(f.id))
    .map(({ tags, manual_order, ...folder }) => ({
      ...folder,
      tags: [...tags],
      ...(manual_order !== undefined && { manual_order: [...manual_order] }),
    }));
  // The chosen folder can be deleted, or moved into a ticked folder, elsewhere while the dialog is
  // open. Move is then disabled, which is what keeps `onMove` from being called with it.
  const destinationExists =
    destination === undefined || available.some((f) => f.id === destination);
  // Back to choosing, so that choosing again does not jump straight on to the second step.
  if (!destinationExists && step === "orphans") setStep("destination");
  const incompleteIds = new Set(
    findIncompleteFolders(flatFolders, recipes, {
      folder_ids: [...folderIds],
      recipe_ids: [...recipeIds],
      destination,
    }),
  );

  const title = `Move ${describeSelection(recipeIds.length, folderIds.length)}`;
  const cancelButton = {
    text: "↩ Cancel",
    dangerous: false,
    onClick: onCancel,
    ariaLabel: "Cancel move",
  };
  const close = () => {
    onCancel();
    return true;
  };
  function moveButton(onClick: () => void) {
    return {
      text: "✔︎ Move",
      dangerous: false,
      onClick,
      ariaLabel: "Confirm move",
      disabled: !destinationExists,
    };
  }

  if (step === "destination") {
    return (
      <Modal
        key="destination"
        title={title}
        buttons={{
          cancel: cancelButton,
          move: moveButton(() => {
            if (incompleteIds.size > 0) setStep("orphans");
            else onMove(destination, orphans);
          }),
        }}
        onEnterClickId="move"
        onClose={close}
      >
        <p className="move-dialog-note">Choose the folder to move to.</p>
        {!destinationExists && (
          <p className="field-error" role="alert">
            The folder you chose is no longer available. Choose another.
          </p>
        )}
        <RecipeFolderSelector
          value={destinationExists ? destination : undefined}
          folders={buildFolderTree(available)}
          onChange={setDestination}
          onCreateFolder={onCreateFolder}
          ariaLabel="Move to folder"
          rootLabel="Recipes (top level)"
        />
      </Modal>
    );
  }

  const choices = [
    {
      id: moveToParentId,
      value: "move_to_parent",
      label: "Move all orphaned children to their parent folder",
    },
    {
      id: cloneFoldersId,
      value: "clone_folders",
      label: "Clone the folder structure and leave unselected children where they are",
    },
  ] as const;

  return (
    <Modal
      key="orphans"
      title={title}
      buttons={{ cancel: cancelButton, move: moveButton(() => onMove(destination, orphans)) }}
      onEnterClickId="move"
      onClose={close}
    >
      <p className="move-dialog-note">Not everything is selected inside:</p>
      <ul className="move-dialog-list">
        {flatFolders
          .filter((f) => incompleteIds.has(f.id))
          .map((f) => (
            <li key={f.id}>{f.name}</li>
          ))}
      </ul>
      <fieldset className="move-dialog-fieldset">
        <legend className="move-dialog-legend">What is not selected</legend>
        {choices.map((choice) => (
          <div key={choice.value} className="move-dialog-choice">
            <input
              type="radio"
              id={choice.id}
              name={`${uid}-orphans`}
              checked={orphans === choice.value}
              onChange={() => setOrphans(choice.value)}
            />
            <label htmlFor={choice.id}>{choice.label}</label>
          </div>
        ))}
      </fieldset>
    </Modal>
  );
}

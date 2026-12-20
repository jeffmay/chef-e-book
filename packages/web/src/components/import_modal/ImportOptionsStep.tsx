import type { FolderMode, RecipeMatchAction } from "@recipe-book/shared";
import type { ReactNode } from "react";
import type { FolderOption } from "./folderOptions.ts";
import type { ImportScope } from "./ImportModal.tsx";
import { ACTION_TEXT, MATCH_ACTIONS, matchActionOf } from "./importText.ts";
import type { ReadonlyDeep } from "type-fest";
import { Modal } from "../modal/Modal.tsx";
import { keepOpen } from "./keepOpen.ts";

export type ImportOptionsStepProps = ReadonlyDeep<{
  title: string;
  scope: ImportScope;
  folders: FolderOption[];
  hasFolders: boolean;
  folderId: string;
  newFolderName: string;
  folderMode: FolderMode;
  onMatch: RecipeMatchAction;
  onFolderIdChange: (folderId: string) => void;
  onNewFolderNameChange: (name: string) => void;
  onFolderModeChange: (mode: FolderMode) => void;
  onMatchChange: (action: RecipeMatchAction) => void;
  onBack: () => void;
  onNext: () => void;
  /** While something "Next" depends on is not known yet. */
  nextDisabled?: boolean;
  /** Closes the import, from a button: see `keepOpen`. */
  onClose: () => void;
}> & {
  readonly children: ReactNode;
};

/** Where the recipes go. The AI's options are passed in as children. */
export function ImportOptionsStep({
  title,
  scope,
  folders,
  hasFolders,
  folderId,
  newFolderName,
  folderMode,
  onMatch,
  onFolderIdChange,
  onNewFolderNameChange,
  onFolderModeChange,
  onMatchChange,
  onBack,
  onNext,
  nextDisabled = false,
  onClose,
  children,
}: ImportOptionsStepProps) {
  return (
    <Modal
      title={title}
      onClose={keepOpen}
      onEnterClickId="next"
      buttons={{
        back: {
          text: "Back",
          dangerous: false,
          onClick: onBack,
        },
        next: { text: "Next", dangerous: false, onClick: onNext, disabled: nextDisabled },
        cancel: { text: "Cancel", dangerous: false, onClick: onClose },
      }}
    >
      <div className="import-modal-body">
        {scope === "recipes" && (
          <>
            <div className="import-modal-field">
              <label htmlFor="import-folder">Destination folder</label>
              <select
                id="import-folder"
                value={folderId}
                onChange={(e) => onFolderIdChange(e.target.value)}
              >
                <option value="">Top level</option>
                {folders.map((f) => (
                  <option key={f.id} value={f.id}>
                    {f.path}
                  </option>
                ))}
              </select>
            </div>
            <div className="import-modal-field">
              <label htmlFor="import-new-folder">New folder inside it (optional)</label>
              <input
                id="import-new-folder"
                type="text"
                value={newFolderName}
                onChange={(e) => onNewFolderNameChange(e.target.value)}
              />
            </div>
            {hasFolders && (
              <fieldset className="import-modal-fieldset">
                <legend>Folders</legend>
                <label className="import-modal-choice">
                  <input
                    type="radio"
                    name="import-folder-mode"
                    id="import-folder-mode-retain"
                    checked={folderMode === "retain"}
                    onChange={() => onFolderModeChange("retain")}
                  />
                  Keep the file's folder structure
                </label>
                <label className="import-modal-choice">
                  <input
                    type="radio"
                    name="import-folder-mode"
                    id="import-folder-mode-flatten"
                    checked={folderMode === "flatten"}
                    onChange={() => onFolderModeChange("flatten")}
                  />
                  Put every recipe straight in the destination
                </label>
              </fieldset>
            )}
            <div className="import-modal-field">
              <label htmlFor="import-on-match">If a recipe is already in the book</label>
              <select
                id="import-on-match"
                value={onMatch}
                onChange={(e) => onMatchChange(matchActionOf(e.target.value))}
              >
                {MATCH_ACTIONS.map((action) => (
                  <option key={action} value={action}>
                    {ACTION_TEXT[action]}
                  </option>
                ))}
              </select>
            </div>
          </>
        )}
        {children}
      </div>
    </Modal>
  );
}

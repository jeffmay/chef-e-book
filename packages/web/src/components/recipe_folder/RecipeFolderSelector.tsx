import {
  type RecipeFolder,
  type RecipeFolderId,
  RecipeFolderId as RecipeFolderIdCompanion,
  loadId,
} from "@recipe-book/shared";
import type { TreeNode } from "primereact/treenode";
import { TreeSelect, type TreeSelectChangeEvent } from "primereact/treeselect";
import { useId, useMemo, useState } from "react";
import "../../styles/treeSelect.css";
import { AcceptOrCancelEditor } from "../accept_or_cancel_editor/AcceptOrCancelEditor.tsx";
import "./RecipeFolderSelector.css";

function folderToNode(folder: RecipeFolder): TreeNode {
  return {
    key: folder.id,
    label: folder.name,
    children:
      folder.children && folder.children.length > 0 ? folder.children.map(folderToNode) : undefined,
  };
}

function buildPath(folders: RecipeFolder[], id: RecipeFolderId): string {
  function find(nodes: RecipeFolder[], target: string): string[] | null {
    for (const n of nodes) {
      if (n.id === target) return [n.name];
      if (n.children) {
        const sub = find(n.children, target);
        if (sub !== null) return [n.name, ...sub];
      }
    }
    return null;
  }
  return find(folders, id)?.join(" / ") ?? id;
}

/** The tree key of the `rootLabel` entry; folder ids are 12 characters, so it cannot be one. */
const ROOT_KEY = "root";

export type RecipeFolderSelectorProps = {
  readonly value: RecipeFolderId | undefined;
  readonly folders: readonly RecipeFolder[];
  readonly onChange: (id: RecipeFolderId | undefined) => void;
  readonly onCreateFolder: (name: string, parent_id?: RecipeFolderId) => RecipeFolder;
  readonly ariaLabel?: string;
  readonly placeholder?: string;
  /**
   * Adds an entry for "no folder" with this name, shown while nothing is chosen, so a user who
   * picks a folder can go back to the top level.
   */
  readonly rootLabel?: string;
};

export function RecipeFolderSelector({
  value,
  folders,
  onChange,
  onCreateFolder,
  ariaLabel = "Select folder",
  placeholder = "— No folder —",
  rootLabel,
}: RecipeFolderSelectorProps) {
  const uid = useId();
  const [adding, setAdding] = useState(false);
  const [newName, setNewName] = useState("");

  const treeNodes = useMemo(() => {
    const nodes = (folders as RecipeFolder[]).map(folderToNode);
    return rootLabel === undefined ? nodes : [{ key: ROOT_KEY, label: rootLabel }, ...nodes];
  }, [folders, rootLabel]);
  const selectedPath = value !== undefined ? buildPath(folders as RecipeFolder[], value) : "";
  const nameError = adding && newName.trim() === "" ? "Subfolder name is required" : null;

  function handleChange(e: TreeSelectChangeEvent): void {
    const v = e.value;
    if (v === null || v === undefined || v === "" || v === ROOT_KEY) {
      onChange(undefined);
    } else if (typeof v === "string") {
      onChange(loadId(RecipeFolderIdCompanion, v));
    }
  }

  function cancelAdd() {
    setAdding(false);
    setNewName("");
  }

  function submitNewFolder() {
    const name = newName.trim();
    if (!name) return;
    const created = onCreateFolder(name, value);
    onChange(loadId(RecipeFolderIdCompanion, created.id));
    setNewName("");
    setAdding(false);
  }

  return (
    <div className="recipe-folder-selector-root">
      <div className="recipe-folder-selector-input-row">
        {/* No folder is `undefined` to the owner. ROOT_KEY only marks the root entry as chosen in
            the tree, and never reaches `value` or `onChange`. */}
        <TreeSelect
          value={value ?? (rootLabel === undefined ? null : ROOT_KEY)}
          options={treeNodes}
          onChange={handleChange}
          selectionMode="single"
          filter
          placeholder={placeholder}
          className="tree-select recipe-folder-selector-tree"
          panelClassName="tree-select-panel"
          inputId={`${uid}-selector`}
          ariaLabel={ariaLabel}
          appendTo={document.body}
        />
        <label
          className="recipe-folder-selector-add-toggle"
          title={value !== undefined ? `Add subfolder under "${selectedPath}"` : "Add root folder"}
        >
          <input
            type="checkbox"
            checked={adding}
            onChange={(e) => {
              if (e.target.checked) setAdding(true);
              else cancelAdd();
            }}
            id={`${uid}-add-toggle`}
            aria-label="Create new subfolder"
          />
          New subfolder
        </label>
      </div>
      {value !== undefined && (
        <span className="recipe-folder-selector-path" aria-label="Selected folder path">
          {selectedPath}
        </span>
      )}
      {adding && (
        <AcceptOrCancelEditor
          cancelLabel="Cancel new folder"
          acceptLabel="Create folder"
          onCancel={cancelAdd}
          onAccept={submitNewFolder}
        >
          <div className="recipe-folder-selector-add-row">
            <input
              className={`recipe-folder-selector-add-input${nameError !== null ? " field-input--error" : ""}`}
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              placeholder="Subfolder name…"
              id={`${uid}-add-name`}
              aria-label="New folder name"
              aria-describedby={
                nameError !== null ? "recipe-folder-selector-name-error" : undefined
              }
              autoFocus
            />
            <button
              type="button"
              onClick={submitNewFolder}
              disabled={nameError !== null}
              aria-label="Create folder"
            >
              ✓
            </button>
            <button type="button" onClick={cancelAdd} aria-label="Cancel new folder">
              ✕
            </button>
            {nameError !== null && (
              <span id="recipe-folder-selector-name-error" className="field-error" role="alert">
                {nameError}
              </span>
            )}
          </div>
        </AcceptOrCancelEditor>
      )}
    </div>
  );
}

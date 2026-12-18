import {
  folderDescendantIds,
  type OrphanHandling,
  type Recipe,
  type RecipeFolder,
  type RecipeFolderId,
  type RecipeId,
  type RecipeVersion,
  type RecipeVersionId,
  type RecipeVersionRef,
} from "@recipe-book/shared";
import { useId, Fragment, type FormEvent, useLayoutEffect, useRef, useState } from "react";
import { useNavigate } from "react-router";
import { AcceptOrCancelEditor } from "../components/accept_or_cancel_editor/AcceptOrCancelEditor.tsx";
import { BulkRecipeFilterBar } from "../components/bulk_recipe_filter_bar/BulkRecipeFilterBar.tsx";
import {
  filterRecipes,
  NO_RECIPE_FILTER,
  pruneFolderTree,
  type BulkRecipeFilter,
} from "../components/bulk_recipe_filter_bar/bulkRecipeFilter.ts";
import { ButtonMenu } from "../components/button_menu/ButtonMenu.tsx";
import { ExpandCollapseAllButton } from "../components/expand_collapse_all_button/ExpandCollapseAllButton.tsx";
import {
  DEFAULT_FOLDER_DELETE_CHOICE,
  FolderDeleteChoices,
  folderContentsOf,
  type FolderDeleteChoice,
} from "../components/folder_delete_choices/FolderDeleteChoices.tsx";
import { ExportNotice } from "../components/export_notice/ExportNotice.tsx";
import { ImportModal } from "../components/import_modal/ImportModal.tsx";
import { Modal } from "../components/modal/Modal.tsx";
import { MoveDialog } from "../components/move_dialog/MoveDialog.tsx";
import { RecipeLabelTable } from "../components/recipe_label_table/RecipeLabelTable.tsx";
import { useBookExport } from "../hooks/useBookExport.ts";
import { useLocalViewState } from "../hooks/useLocalViewState.ts";
import { useMobileView } from "../hooks/useMobileView.ts";
import { useBookDoc } from "../contexts/docContext.ts";
import { useIngredientStore } from "../hooks/useIngredientStore.ts";
import { useRecipeLabelStore } from "../hooks/useRecipeLabelStore.ts";
import { useRecipeFolderStore } from "../hooks/useRecipeFolderStore.ts";
import { latestVersion, useRecipeStore } from "../hooks/useRecipeStore.ts";
import { useStartSession } from "../hooks/useStartSession.ts";
import "./BulkRecipeEditorPage.css";
import {
  BULK_RECIPE_VIEW_KEY,
  BulkRecipeViewState,
  collapseAllBelow,
  collapsedFolderIds,
  collapsedRecipeIds,
  expandAllBelow,
  expandCollapseAllAction,
  fullyExpandedBulkRecipeView,
  toggleFolderCollapsed,
  toggleRecipeCollapsed,
  toggleRootCollapsed,
} from "./bulkRecipeViewState.ts";

// ---------------------------------------------------------------------------
// Tree row types
// ---------------------------------------------------------------------------

interface FolderRow {
  readonly kind: "folder";
  readonly folder: RecipeFolder;
  readonly depth: number;
}

interface RecipeRow {
  readonly kind: "recipe";
  readonly recipe: Recipe;
  readonly depth: number;
}

interface VersionRow {
  readonly kind: "version";
  readonly version: RecipeVersion;
  readonly recipeId: RecipeId;
  readonly depth: number;
}

type TreeRow = FolderRow | RecipeRow | VersionRow;

// ---------------------------------------------------------------------------
// CreatingFolderState — discriminated union replacing the null/undefined sentinel
// ---------------------------------------------------------------------------

type CreatingFolderState =
  | { readonly kind: "idle" }
  | { readonly kind: "creating"; readonly parentId: RecipeFolderId | undefined };

const FOLDER_IDLE = { kind: "idle" } as const satisfies CreatingFolderState;

// ---------------------------------------------------------------------------
// EditingFolderState — inline rename state for existing folders
// ---------------------------------------------------------------------------

type EditingFolderState =
  | { readonly kind: "idle" }
  | { readonly kind: "editing"; readonly folderId: RecipeFolderId; readonly name: string };

const FOLDER_EDIT_IDLE = { kind: "idle" } as const satisfies EditingFolderState;

// ---------------------------------------------------------------------------
// NewFolderRow
// ---------------------------------------------------------------------------

type NewFolderRowProps = {
  readonly depth: number;
  readonly name: string;
  readonly onNameChange: (name: string) => void;
  readonly onSubmit: (e: FormEvent) => void;
  readonly onCancel: () => void;
};

function NewFolderRow({ depth, name, onNameChange, onSubmit, onCancel }: NewFolderRowProps) {
  const uid = useId();
  const formRef = useRef<HTMLFormElement>(null);

  return (
    <tr className="bulk-recipe-editor-row bulk-recipe-editor-row--new-folder">
      <td className="bulk-recipe-editor-td bulk-recipe-editor-td--select" />
      <td className="bulk-recipe-editor-td bulk-recipe-editor-td--name" data-depth={depth}>
        <div className="bulk-recipe-editor-td-name-inner">
          {/* Enter goes through `requestSubmit` so the form's own `onSubmit`
              runs; `requestSubmit` ignores the disabled confirm button, so
              that handler must itself reject an empty name. */}
          <AcceptOrCancelEditor
            cancelLabel="Cancel new folder"
            acceptLabel="Confirm new folder"
            onCancel={onCancel}
            onAccept={() => formRef.current?.requestSubmit()}
          >
            <form ref={formRef} className="bulk-recipe-editor-new-folder-form" onSubmit={onSubmit}>
              <input
                type="text"
                id={`${uid}-name`}
                className="bulk-recipe-editor-new-folder-input"
                value={name}
                onChange={(e) => onNameChange(e.target.value)}
                aria-label="New folder name"
                autoFocus
              />
              <button
                type="submit"
                className="bulk-recipe-editor-new-folder-confirm"
                disabled={name.trim() === ""}
                aria-label="Confirm new folder"
              >
                ✔︎
              </button>
              <button
                type="button"
                className="bulk-recipe-editor-new-folder-cancel"
                onClick={onCancel}
                aria-label="Cancel new folder"
              >
                ↩
              </button>
            </form>
          </AcceptOrCancelEditor>
        </div>
      </td>
      <td className="bulk-recipe-editor-td bulk-recipe-editor-td--date" />
      <td className="bulk-recipe-editor-td bulk-recipe-editor-td--date" />
      <td className="bulk-recipe-editor-td bulk-recipe-editor-td--actions" />
    </tr>
  );
}

// ---------------------------------------------------------------------------
// Tree building
// ---------------------------------------------------------------------------

function sortLevelRecipes(recipes: Recipe[]): Recipe[] {
  return [...recipes].sort((a, b) => b.updated_at - a.updated_at);
}

// Folders and recipes are expanded unless they are listed as collapsed, so anything
// created after the view state was last written shows up expanded. `shownVersions` is the filter's
// versions (`undefined` for no filter, which shows them all).
function buildRows(
  folders: RecipeFolder[],
  allRecipes: Recipe[],
  parentFolderId: RecipeFolderId | undefined,
  collapsedFolders: ReadonlySet<RecipeFolderId>,
  collapsedRecipes: ReadonlySet<RecipeId>,
  shownVersions: ReadonlySet<RecipeVersionId> | undefined,
  depth: number,
): TreeRow[] {
  const rows: TreeRow[] = [];

  for (const folder of folders) {
    rows.push({ kind: "folder", folder, depth });
    if (!collapsedFolders.has(folder.id)) {
      rows.push(
        ...buildRows(
          folder.children ?? [],
          allRecipes,
          folder.id,
          collapsedFolders,
          collapsedRecipes,
          shownVersions,
          depth + 1,
        ),
      );
    }
  }

  const levelRecipes = sortLevelRecipes(
    allRecipes.filter((r) => r.parent_folder_id === parentFolderId),
  );

  for (const recipe of levelRecipes) {
    rows.push({ kind: "recipe", recipe, depth });
    if (!collapsedRecipes.has(recipe.id)) {
      const sorted = [...recipe.versions].reverse();
      for (const version of sorted) {
        if (shownVersions !== undefined && !shownVersions.has(version.id)) continue;
        rows.push({ kind: "version", version, recipeId: recipe.id, depth: depth + 1 });
      }
    }
  }

  return rows;
}

// ---------------------------------------------------------------------------
// Component
// ---------------------------------------------------------------------------

/** "a", "a and b", "a, b and c". */
function joinWords(words: readonly string[]): string {
  if (words.length <= 1) return words.join("");
  return `${words.slice(0, -1).join(", ")} and ${words.at(-1)}`;
}

export function BulkRecipeEditorPage() {
  const navigate = useNavigate();
  const { doc } = useBookDoc();
  const { recipes, removeRecipesAndVersions, merge } = useRecipeStore();
  const { ingredients } = useIngredientStore();
  const { exportRecipesFile, summary: exportSummary, dismissSummary } = useBookExport();
  const { folders, flatFolders, createFolder, updateFolder, deleteFolders, moveItems } =
    useRecipeFolderStore();
  const { recipeLabels, deleteRecipeLabels } = useRecipeLabelStore();
  const startSession = useStartSession();
  const isMobileView = useMobileView();

  // Which folders/recipes are expanded is device-local and outlives the page, so it lives in
  // localStorage rather than in the synced Yjs doc. Nothing stored means fully expanded.
  const { viewState, setViewState } = useLocalViewState(
    BULK_RECIPE_VIEW_KEY,
    BulkRecipeViewState,
    fullyExpandedBulkRecipeView,
  );
  const rootExpanded = !viewState.root_collapsed;
  const collapsedFolders = collapsedFolderIds(viewState);
  const collapsedRecipes = collapsedRecipeIds(viewState);

  const [showImport, setShowImport] = useState(false);
  const [filter, setFilter] = useState<BulkRecipeFilter>({
    ...NO_RECIPE_FILTER,
    ingredient_ids: [],
  });
  // The virtual "Recipes" row's checkbox. It stands for the whole book, so ticking it selects
  // nothing by itself: it only offers "Select all children" (and none of Delete, Move or Export).
  const [rootSelected, setRootSelected] = useState(false);
  const [selectedRecipeIds, setSelectedRecipeIds] = useState<ReadonlySet<RecipeId>>(new Set());
  // Versions ticked on their own rows. A version of a ticked recipe is implied by the recipe and
  // goes with it, so only versions of recipes that are not ticked are deleted on their own.
  const [selectedVersionIds, setSelectedVersionIds] = useState<ReadonlySet<RecipeVersionId>>(
    new Set(),
  );
  // Folders ticked on their own rows. What happens to what is inside them is chosen in the
  // delete confirmation (`folderDeleteChoice`).
  const [selectedFolderIds, setSelectedFolderIds] = useState<ReadonlySet<RecipeFolderId>>(
    new Set(),
  );
  const [folderDeleteChoice, setFolderDeleteChoice] = useState<FolderDeleteChoice>(
    DEFAULT_FOLDER_DELETE_CHOICE,
  );
  const [showMergeForm, setShowMergeForm] = useState(false);
  const [mergeName, setMergeName] = useState("");
  const [mergeError, setMergeError] = useState<string | null>(null);
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);
  const [showMove, setShowMove] = useState(false);

  // Inline folder-creation state.
  const [creatingFolder, setCreatingFolder] = useState<CreatingFolderState>(FOLDER_IDLE);
  const [newFolderName, setNewFolderName] = useState("");

  // Inline folder-rename state.
  const [editingFolder, setEditingFolder] = useState<EditingFolderState>(FOLDER_EDIT_IDLE);

  const moveBtnRef = useRef<HTMLButtonElement>(null);
  const deleteBtnRef = useRef<HTMLButtonElement>(null);
  const mergeFormRef = useRef<HTMLFormElement>(null);
  const renameFolderFormRef = useRef<HTMLFormElement>(null);

  // Keyed by folder id — lets us restore focus to a specific name span after rename.
  const folderNameRefs = useRef<Map<string, HTMLElement | null>>(new Map());
  // Set before calling setEditingFolder(idle); cleared by useLayoutEffect after the render.
  const pendingFocusFolderRef = useRef<string | undefined>(undefined);

  useLayoutEffect(() => {
    if (pendingFocusFolderRef.current !== undefined) {
      folderNameRefs.current.get(pendingFocusFolderRef.current)?.focus();
      pendingFocusFolderRef.current = undefined;
    }
  });

  // What the filter lets through. An ingredient deleted since it was picked cannot match
  // anything, so it is dropped rather than hiding every recipe under "all".
  const knownFilter: BulkRecipeFilter = {
    ...filter,
    ingredient_ids: filter.ingredient_ids.filter((id) => ingredients.some((i) => i.id === id)),
  };
  const filtered = filterRecipes(knownFilter, recipes, flatFolders);
  const shownRecipes = filtered.active
    ? recipes.filter((r) => filtered.recipe_ids.has(r.id))
    : recipes;
  const shownFolders = filtered.active ? pruneFolderTree(folders, filtered.folder_ids) : folders;
  const shownFlatFolders = filtered.active
    ? flatFolders.filter((f) => filtered.folder_ids.has(f.id))
    : flatFolders;

  // Rows start at depth 1; depth 0 is reserved for the virtual root "Recipes" row.
  const visibleRows = buildRows(
    shownFolders,
    shownRecipes,
    undefined,
    collapsedFolders,
    collapsedRecipes,
    filtered.active ? filtered.version_ids : undefined,
    1,
  );

  const selectedArray = [...selectedRecipeIds];
  const someSelected = selectedArray.length > 0;
  const selectedVersionRefs: RecipeVersionRef[] = recipes
    .filter((r) => !selectedRecipeIds.has(r.id))
    .flatMap((r) =>
      r.versions
        .filter((v) => selectedVersionIds.has(v.id))
        .map((v) => ({ recipe_id: r.id, version_id: v.id })),
    );
  const someVersionsSelected = selectedVersionRefs.length > 0;
  // Recipes that would be left with no versions at all (they stay, empty, and can be saved onto).
  const emptiedRecipeTitles = recipes
    .filter((r) => {
      const doomed = selectedVersionRefs.filter((ref) => ref.recipe_id === r.id).length;
      return doomed > 0 && doomed === r.versions.length;
    })
    .map((r) => r.title);
  // "Select all" takes the recipes the filter shows, which is every recipe when there is no filter.
  const allSelected =
    shownRecipes.length > 0 && shownRecipes.every((r) => selectedRecipeIds.has(r.id));
  const someRecipesSelected = shownRecipes.some((r) => selectedRecipeIds.has(r.id));

  // Folders that still exist (one deleted elsewhere drops out of the selection by itself).
  const selectedFolderArray = flatFolders
    .filter((f) => selectedFolderIds.has(f.id))
    .map((f) => f.id);
  const someFoldersSelected = selectedFolderArray.length > 0;
  // Recipes deleted on their own go first, so what the folders do to their contents leaves them out.
  const recipesLeftForFolders = recipes.filter((r) => !selectedRecipeIds.has(r.id));
  const recipesDeletedWithFolders = recipes.filter((r) => selectedRecipeIds.has(r.id));
  // Everything inside the ticked folders (the whole book, when the root is ticked), at any depth,
  // that is not ticked yet and that the filter shows.
  const childFolderIds = folderDescendantIds(
    flatFolders,
    rootSelected ? flatFolders.map((f) => f.id) : selectedFolderArray,
  );
  const shownFolderIds = new Set(shownFlatFolders.map((f) => f.id));
  const unselectedChildFolderIds = [...childFolderIds].filter(
    (id) => !selectedFolderIds.has(id) && shownFolderIds.has(id),
  );
  const unselectedChildRecipeIds = shownRecipes
    .filter(
      (r) =>
        (rootSelected ||
          (r.parent_folder_id !== undefined && childFolderIds.has(r.parent_folder_id))) &&
        !selectedRecipeIds.has(r.id),
    )
    .map((r) => r.id);
  const hasUnselectedChildren =
    unselectedChildFolderIds.length > 0 || unselectedChildRecipeIds.length > 0;
  // Something other than the root's placeholder is ticked, so there is something to act on.
  const hasRealSelection = someSelected || someVersionsSelected || someFoldersSelected;

  // What the Delete button and its confirmation call the selection.
  const deleteParts = [
    someSelected && { noun: "recipe", count: selectedArray.length },
    someVersionsSelected && { noun: "version", count: selectedVersionRefs.length },
    someFoldersSelected && { noun: "folder", count: selectedFolderArray.length },
  ].filter((part) => part !== false);
  const deleteNoun = joinWords(deleteParts.map((part) => `${part.noun}s`));
  const deleteSummary = joinWords(
    deleteParts.map((part) => `${part.count} ${part.noun}${part.count !== 1 ? "s" : ""}`),
  );

  function toggleFolder(id: RecipeFolderId): void {
    setViewState((prev) => toggleFolderCollapsed(prev, id));
  }

  function toggleRecipeExpand(id: RecipeId): void {
    setViewState((prev) => toggleRecipeCollapsed(prev, id));
  }

  // What the collapse/expand icon on a folder (the root when undefined) does: collapses everything
  // below it while any of it is open, otherwise expands it all (and the row itself).
  function collapseOrExpandBelow(parentId: RecipeFolderId | undefined): void {
    setViewState((prev) =>
      expandCollapseAllAction(prev, parentId, flatFolders, recipes) === "collapse_all"
        ? collapseAllBelow(prev, parentId, flatFolders, recipes)
        : expandAllBelow(prev, parentId, flatFolders, recipes),
    );
  }

  // The icon for a folder row (or the root), or nothing when there is nothing below to toggle.
  function renderExpandCollapseAll(parentId: RecipeFolderId | undefined, rowName: string) {
    const action = expandCollapseAllAction(viewState, parentId, flatFolders, recipes);
    if (action === undefined) return null;
    return (
      <ExpandCollapseAllButton
        action={action}
        label={`${action === "collapse_all" ? "Collapse" : "Expand"} all below ${rowName}`}
        onClick={() => collapseOrExpandBelow(parentId)}
      />
    );
  }

  function toggleRecipeSelect(id: RecipeId): void {
    setSelectedRecipeIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  function toggleFolderSelect(id: RecipeFolderId): void {
    setSelectedFolderIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  function toggleVersionSelect(id: RecipeVersionId): void {
    setSelectedVersionIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  function selectAllChildren(): void {
    setSelectedFolderIds((prev) => new Set([...prev, ...unselectedChildFolderIds]));
    setSelectedRecipeIds((prev) => new Set([...prev, ...unselectedChildRecipeIds]));
  }

  function toggleAll(): void {
    if (allSelected) {
      const shown = new Set(shownRecipes.map((r) => r.id));
      setSelectedRecipeIds((prev) => new Set([...prev].filter((id) => !shown.has(id))));
    } else {
      setSelectedRecipeIds((prev) => new Set([...prev, ...shownRecipes.map((r) => r.id)]));
    }
  }

  function clearSelection(): void {
    setRootSelected(false);
    setSelectedRecipeIds(new Set());
    setSelectedVersionIds(new Set());
    setSelectedFolderIds(new Set());
    setShowMergeForm(false);
    setMergeName("");
    setMergeError(null);
  }

  function handleDeleteConfirm(): void {
    // One transaction, so one Undo brings everything back. Recipes and versions go first, so
    // moving a folder's contents never rewrites a recipe that is about to be deleted.
    doc.transact(() => {
      removeRecipesAndVersions(selectedArray, selectedVersionRefs);
      if (someFoldersSelected) {
        deleteFolders(selectedFolderArray, folderContentsOf(folderDeleteChoice));
      }
    });
    clearSelection();
    setFolderDeleteChoice(DEFAULT_FOLDER_DELETE_CHOICE);
    setShowDeleteConfirm(false);
  }

  function handleDeleteCancel(): void {
    setFolderDeleteChoice(DEFAULT_FOLDER_DELETE_CHOICE);
    setShowDeleteConfirm(false);
    deleteBtnRef.current?.focus();
  }

  function handleMove(destination: RecipeFolderId | undefined, orphans: OrphanHandling): void {
    moveItems({ folder_ids: selectedFolderArray, recipe_ids: selectedArray, destination }, orphans);
    clearSelection();
    setShowMove(false);
  }

  function handleMoveCancel(): void {
    setShowMove(false);
    moveBtnRef.current?.focus();
  }

  function handleMergeCancel(): void {
    setShowMergeForm(false);
    setMergeName("");
    setMergeError(null);
  }

  function handleMergeSubmit(e: FormEvent): void {
    e.preventDefault();
    const name = mergeName.trim();
    if (name === "" || selectedArray.length < 2) return;
    try {
      merge(selectedArray, name);
      setMergeName("");
      setShowMergeForm(false);
      clearSelection();
    } catch (err) {
      setMergeError(err instanceof Error ? err.message : "Merge failed. Please try again.");
    }
  }

  function editRecipe(recipe: Recipe): void {
    const latest = latestVersion(recipe);
    if (latest !== undefined) {
      navigate(`/recipes/${recipe.id}/v/${latest.id}`);
    } else {
      navigate(`/recipes/${recipe.id}`);
    }
  }

  // ---------------------------------------------------------------------------
  // New-menu helpers
  // ---------------------------------------------------------------------------

  function handleNewRecipe(parentFolderId: RecipeFolderId | undefined): void {
    if (parentFolderId !== undefined) {
      navigate("/recipes/new", { state: { parentFolderId } });
    } else {
      navigate("/recipes/new");
    }
  }

  function handleStartNewFolder(parentId: RecipeFolderId | undefined): void {
    setCreatingFolder({ kind: "creating", parentId });
    setNewFolderName("");
  }

  function handleNewFolderSubmit(e: FormEvent): void {
    e.preventDefault();
    const name = newFolderName.trim();
    if (name === "" || creatingFolder.kind !== "creating") return;
    createFolder(name, creatingFolder.parentId);
    setCreatingFolder(FOLDER_IDLE);
    setNewFolderName("");
  }

  function handleNewFolderCancel(): void {
    setCreatingFolder(FOLDER_IDLE);
    setNewFolderName("");
  }

  // ---------------------------------------------------------------------------
  // Rename-folder helpers
  // ---------------------------------------------------------------------------

  function handleStartRenameFolder(folder: RecipeFolder): void {
    setEditingFolder({ kind: "editing", folderId: folder.id, name: folder.name });
  }

  function handleRenameFolderSubmit(e: FormEvent, folder: RecipeFolder): void {
    e.preventDefault();
    if (editingFolder.kind !== "editing") return;
    const name = editingFolder.name.trim();
    if (name === "") return;
    updateFolder({ ...folder, name });
    pendingFocusFolderRef.current = editingFolder.folderId;
    setEditingFolder(FOLDER_EDIT_IDLE);
  }

  // restoreFocus=true for explicit keyboard/button cancel; false for blur-triggered cancel
  // (where focus has already moved to the element the user clicked).
  function handleRenameFolderCancel(restoreFocus = true): void {
    if (restoreFocus && editingFolder.kind === "editing") {
      pendingFocusFolderRef.current = editingFolder.folderId;
    }
    setEditingFolder(FOLDER_EDIT_IDLE);
  }

  const isCreatingAtRoot =
    creatingFolder.kind === "creating" && creatingFolder.parentId === undefined;

  return (
    <main className="bulk-recipe-editor-page" aria-label="Recipes">
      <div className="bulk-recipe-editor-header">
        <h1 className="bulk-recipe-editor-title">Recipes</h1>
        <button
          type="button"
          className="bulk-recipe-editor-new-btn"
          onClick={() => setShowImport(true)}
          aria-label="Import recipes"
        >
          ↳ Import
        </button>
        <button
          type="button"
          className="bulk-recipe-editor-new-btn"
          onClick={() => navigate("/recipes/new")}
          aria-label="New Recipe"
        >
          ➕ Recipe
        </button>
      </div>
      {showImport && <ImportModal scope="recipes" onClose={() => setShowImport(false)} />}

      <RecipeLabelTable labels={recipeLabels} recipes={recipes} onDelete={deleteRecipeLabels} />

      <BulkRecipeFilterBar
        filter={knownFilter}
        ingredients={ingredients}
        shownRecipeCount={shownRecipes.length}
        totalRecipeCount={recipes.length}
        onChange={setFilter}
      />

      {/* Bulk action bar */}
      {(hasRealSelection || rootSelected) && (
        <div className="bulk-recipe-editor-bulk-bar" role="region" aria-label="Recipe bulk actions">
          <button type="button" className="bulk-recipe-editor-bulk-clear" onClick={clearSelection}>
            Clear
          </button>
          {hasUnselectedChildren && (
            <button
              type="button"
              className="bulk-recipe-editor-bulk-btn"
              onClick={selectAllChildren}
            >
              Select all children
            </button>
          )}
          {someSelected && (
            <span className="bulk-recipe-editor-bulk-count">{selectedArray.length} selected</span>
          )}
          {someFoldersSelected && (
            <span className="bulk-recipe-editor-bulk-count">
              {selectedFolderArray.length} folder{selectedFolderArray.length !== 1 ? "s" : ""}{" "}
              selected
            </span>
          )}
          {someVersionsSelected && (
            <span className="bulk-recipe-editor-bulk-count">
              {selectedVersionRefs.length} version{selectedVersionRefs.length !== 1 ? "s" : ""}{" "}
              selected
            </span>
          )}
          {someSelected && (
            <button
              type="button"
              className="bulk-recipe-editor-bulk-btn"
              onClick={() => exportRecipesFile(selectedArray)}
              aria-label="Export selected recipes"
            >
              Export
            </button>
          )}
          {(someSelected || someFoldersSelected) && (
            <button
              ref={moveBtnRef}
              type="button"
              className="bulk-recipe-editor-bulk-btn"
              onClick={() => setShowMove(true)}
              aria-label={`Move selected ${joinWords(
                deleteParts.filter((p) => p.noun !== "version").map((p) => `${p.noun}s`),
              )}`}
            >
              Move
            </button>
          )}
          {hasRealSelection && (
            <button
              ref={deleteBtnRef}
              type="button"
              className="bulk-recipe-editor-bulk-btn"
              onClick={() => setShowDeleteConfirm(true)}
              aria-label={`Delete selected ${deleteNoun}`}
            >
              Delete
            </button>
          )}
          {selectedArray.length >= 2 && (
            <>
              {showMergeForm ? (
                <AcceptOrCancelEditor
                  cancelLabel="Cancel merge"
                  acceptLabel="Confirm merge"
                  onCancel={handleMergeCancel}
                  onAccept={() => mergeFormRef.current?.requestSubmit()}
                >
                  <form
                    ref={mergeFormRef}
                    className="bulk-recipe-editor-merge-form"
                    onSubmit={handleMergeSubmit}
                  >
                    <input
                      type="text"
                      className="bulk-recipe-editor-merge-input"
                      value={mergeName}
                      onChange={(e) => {
                        setMergeName(e.target.value);
                        setMergeError(null);
                      }}
                      id="bulk-recipe-editor-merge-name"
                      aria-label="Merged recipe name"
                      autoFocus
                    />
                    {mergeError !== null && (
                      <span className="bulk-recipe-editor-merge-error" role="alert">
                        {mergeError}
                      </span>
                    )}
                    <button
                      type="submit"
                      className="bulk-recipe-editor-bulk-btn"
                      disabled={mergeName.trim() === ""}
                      aria-label="Confirm merge"
                    >
                      Confirm
                    </button>
                    <button
                      type="button"
                      className="bulk-recipe-editor-bulk-btn"
                      onClick={handleMergeCancel}
                      aria-label="Cancel merge"
                    >
                      Cancel
                    </button>
                  </form>
                </AcceptOrCancelEditor>
              ) : (
                <button
                  type="button"
                  className="bulk-recipe-editor-bulk-btn"
                  onClick={() => setShowMergeForm(true)}
                  aria-label="Merge selected recipes"
                >
                  Merge
                </button>
              )}
            </>
          )}
        </div>
      )}

      {exportSummary !== null && (
        <ExportNotice summary={exportSummary} onDismiss={dismissSummary} />
      )}

      {showMove && (someSelected || someFoldersSelected) && (
        <MoveDialog
          folderIds={selectedFolderArray}
          recipeIds={selectedArray}
          flatFolders={flatFolders}
          recipes={recipes}
          onCreateFolder={createFolder}
          onMove={handleMove}
          onCancel={handleMoveCancel}
        />
      )}

      {/* Delete confirm dialog */}
      {showDeleteConfirm && (
        <Modal
          title={`Delete ${deleteSummary}?`}
          ariaLabel={`Confirm delete ${deleteNoun}`}
          buttons={{
            cancel: {
              text: "↩ Cancel",
              dangerous: false,
              onClick: handleDeleteCancel,
              ariaLabel: "Cancel delete",
            },
            delete: {
              text: "✔︎ Delete",
              dangerous: true,
              onClick: handleDeleteConfirm,
              ariaLabel: "Confirm delete",
            },
          }}
          onEnterClickId="cancel"
          onClose={() => {
            handleDeleteCancel();
            return true;
          }}
        >
          <p className="bulk-recipe-editor-delete-subtitle">
            You can bring it back with Undo until you close this book.
          </p>
          {someFoldersSelected && (
            <FolderDeleteChoices
              folderIds={selectedFolderArray}
              flatFolders={flatFolders}
              folderTree={folders}
              recipes={recipesLeftForFolders}
              deletedRecipes={recipesDeletedWithFolders}
              value={folderDeleteChoice}
              onChange={setFolderDeleteChoice}
            />
          )}
          {emptiedRecipeTitles.length > 0 && (
            <>
              <p className="bulk-recipe-editor-delete-subtitle">
                {emptiedRecipeTitles.length} recipe{emptiedRecipeTitles.length !== 1 ? "s" : ""}{" "}
                will be left with no versions:
              </p>
              <ul className="bulk-recipe-editor-delete-list">
                {emptiedRecipeTitles.map((title, index) => (
                  <li key={`${index}-${title}`}>{title}</li>
                ))}
              </ul>
            </>
          )}
        </Modal>
      )}

      {/* Table — always rendered; empty state lives inside tbody */}
      <table className="bulk-recipe-editor-table" aria-label="Recipe list">
        <thead>
          <tr>
            <th className="bulk-recipe-editor-th bulk-recipe-editor-th--select">
              <input
                type="checkbox"
                checked={allSelected}
                ref={(el) => {
                  if (el) el.indeterminate = someRecipesSelected && !allSelected;
                }}
                onChange={toggleAll}
                id="bulk-recipe-editor-select-all"
                aria-label="Select all recipes"
              />
            </th>
            <th className="bulk-recipe-editor-th bulk-recipe-editor-th--name">Name</th>
            <th className="bulk-recipe-editor-th bulk-recipe-editor-th--date">Created</th>
            <th className="bulk-recipe-editor-th bulk-recipe-editor-th--date">Updated</th>
            <th className="bulk-recipe-editor-th bulk-recipe-editor-th--actions">
              {!isMobileView && "Actions"}
            </th>
          </tr>
        </thead>
        <tbody>
          {/* Virtual root "Recipes" folder row (depth 0) */}
          <tr className="bulk-recipe-editor-row bulk-recipe-editor-row--folder bulk-recipe-editor-row--root">
            <td className="bulk-recipe-editor-td bulk-recipe-editor-td--select">
              <input
                type="checkbox"
                checked={rootSelected}
                onChange={() => setRootSelected((prev) => !prev)}
                id="bulk-recipe-editor-select-root"
                aria-label="Select Recipes folder"
              />
            </td>
            <td className="bulk-recipe-editor-td bulk-recipe-editor-td--name" data-depth={0}>
              <div className="bulk-recipe-editor-td-name-inner">
                <button
                  type="button"
                  className="bulk-recipe-editor-expand-btn"
                  onClick={() => setViewState(toggleRootCollapsed)}
                  aria-expanded={rootExpanded}
                  aria-label={`${rootExpanded ? "Collapse" : "Expand"} Recipes folder`}
                >
                  <span className="bulk-recipe-editor-expand-icon" aria-hidden>
                    {rootExpanded ? "▼" : "▶"}
                  </span>
                </button>
                <span className="bulk-recipe-editor-folder-icon" aria-hidden>
                  📁
                </span>
                <span className="bulk-recipe-editor-name">Recipes</span>
                {renderExpandCollapseAll(undefined, "Recipes")}
              </div>
            </td>
            <td className="bulk-recipe-editor-td bulk-recipe-editor-td--date">—</td>
            <td className="bulk-recipe-editor-td bulk-recipe-editor-td--date">—</td>
            <td className="bulk-recipe-editor-td bulk-recipe-editor-td--actions">
              <ButtonMenu
                defaultButton={{
                  label: "➕ Recipe",
                  onSelect: () => handleNewRecipe(undefined),
                  ariaLabel: "New recipe in Recipes",
                }}
                buttons={[{ label: "📂 Folder", onSelect: () => handleStartNewFolder(undefined) }]}
                menuLabel="New item in Recipes"
                hideDefault={isMobileView}
              />
            </td>
          </tr>

          {/* Inline folder-creation row at root level (depth 1) */}
          {isCreatingAtRoot && (
            <NewFolderRow
              depth={1}
              name={newFolderName}
              onNameChange={setNewFolderName}
              onSubmit={handleNewFolderSubmit}
              onCancel={handleNewFolderCancel}
            />
          )}

          {/* Content rows — shown only when root is expanded */}
          {rootExpanded &&
            (visibleRows.length === 0 ? (
              <tr className="bulk-recipe-editor-row bulk-recipe-editor-row--empty">
                <td className="bulk-recipe-editor-td" colSpan={5}>
                  <p className="bulk-recipe-editor-empty">
                    {filtered.active
                      ? "No recipes match the filter."
                      : "No recipes yet. Create your first one!"}
                  </p>
                </td>
              </tr>
            ) : (
              visibleRows.map((row) => {
                if (row.kind === "folder") {
                  const { folder, depth } = row;
                  const isExpanded = !collapsedFolders.has(folder.id);
                  const isCreatingHere =
                    creatingFolder.kind === "creating" && creatingFolder.parentId === folder.id;
                  return (
                    <Fragment key={`folder-${folder.id}`}>
                      <tr
                        className={`bulk-recipe-editor-row bulk-recipe-editor-row--folder${selectedFolderIds.has(folder.id) ? " bulk-recipe-editor-row--selected" : ""}`}
                      >
                        <td className="bulk-recipe-editor-td bulk-recipe-editor-td--select">
                          <input
                            type="checkbox"
                            checked={selectedFolderIds.has(folder.id)}
                            onChange={() => toggleFolderSelect(folder.id)}
                            id={`bulk-recipe-editor-select-folder-${folder.id}`}
                            aria-label={`Select folder ${folder.name}`}
                          />
                        </td>
                        <td
                          className="bulk-recipe-editor-td bulk-recipe-editor-td--name"
                          data-depth={depth}
                        >
                          <div className="bulk-recipe-editor-td-name-inner">
                            <button
                              type="button"
                              className="bulk-recipe-editor-expand-btn"
                              onClick={() => toggleFolder(folder.id)}
                              aria-expanded={isExpanded}
                              aria-label={`${isExpanded ? "Collapse" : "Expand"} folder ${folder.name}`}
                            >
                              <span className="bulk-recipe-editor-expand-icon" aria-hidden>
                                {isExpanded ? "▼" : "▶"}
                              </span>
                            </button>
                            <span className="bulk-recipe-editor-folder-icon" aria-hidden>
                              📁
                            </span>
                            {editingFolder.kind === "editing" &&
                            editingFolder.folderId === folder.id ? (
                              <AcceptOrCancelEditor
                                cancelLabel="Cancel rename folder"
                                acceptLabel="Confirm rename folder"
                                onCancel={() => handleRenameFolderCancel()}
                                onAccept={() => renameFolderFormRef.current?.requestSubmit()}
                              >
                                <form
                                  ref={renameFolderFormRef}
                                  className="bulk-recipe-editor-rename-folder-form"
                                  onSubmit={(e) => handleRenameFolderSubmit(e, folder)}
                                  onBlur={(e) => {
                                    const related = e.relatedTarget;
                                    if (
                                      !(related instanceof Node) ||
                                      !e.currentTarget.contains(related)
                                    ) {
                                      handleRenameFolderCancel(false);
                                    }
                                  }}
                                >
                                  <input
                                    type="text"
                                    id={`bulk-recipe-editor-rename-folder-${folder.id}`}
                                    className="bulk-recipe-editor-rename-folder-input"
                                    value={editingFolder.name}
                                    onChange={(e) =>
                                      setEditingFolder({
                                        kind: "editing",
                                        folderId: folder.id,
                                        name: e.target.value,
                                      })
                                    }
                                    aria-label={`Rename folder ${folder.name}`}
                                    autoFocus
                                  />
                                  <button
                                    type="button"
                                    className="bulk-recipe-editor-rename-folder-cancel"
                                    onClick={() => handleRenameFolderCancel()}
                                    aria-label="Cancel rename folder"
                                  >
                                    ↩
                                  </button>
                                  <button
                                    type="submit"
                                    className="bulk-recipe-editor-rename-folder-confirm"
                                    disabled={editingFolder.name.trim() === ""}
                                    aria-label="Confirm rename folder"
                                  >
                                    ✔︎
                                  </button>
                                </form>
                              </AcceptOrCancelEditor>
                            ) : (
                              <span
                                className="bulk-recipe-editor-name bulk-recipe-editor-name--editable"
                                tabIndex={0}
                                title="Double-click or press Enter to rename"
                                ref={(el) => {
                                  if (el) folderNameRefs.current.set(folder.id, el);
                                  else folderNameRefs.current.delete(folder.id);
                                }}
                                onDoubleClick={() => handleStartRenameFolder(folder)}
                                onKeyDown={(e) => {
                                  if (e.key === "Enter" || e.key === "F2") {
                                    e.preventDefault();
                                    handleStartRenameFolder(folder);
                                  }
                                }}
                              >
                                {folder.name}
                              </span>
                            )}
                            {!(
                              editingFolder.kind === "editing" &&
                              editingFolder.folderId === folder.id
                            ) && renderExpandCollapseAll(folder.id, `folder ${folder.name}`)}
                          </div>
                        </td>
                        <td className="bulk-recipe-editor-td bulk-recipe-editor-td--date">—</td>
                        <td className="bulk-recipe-editor-td bulk-recipe-editor-td--date">—</td>
                        <td className="bulk-recipe-editor-td bulk-recipe-editor-td--actions">
                          <ButtonMenu
                            defaultButton={{
                              label: "➕ Recipe",
                              onSelect: () => handleNewRecipe(folder.id),
                              ariaLabel: `New recipe in folder ${folder.name}`,
                            }}
                            buttons={[
                              {
                                label: "📂 Folder",
                                onSelect: () => handleStartNewFolder(folder.id),
                              },
                            ]}
                            menuLabel={`New item in folder ${folder.name}`}
                            hideDefault={isMobileView}
                          />
                        </td>
                      </tr>
                      {isCreatingHere && (
                        <NewFolderRow
                          depth={depth + 1}
                          name={newFolderName}
                          onNameChange={setNewFolderName}
                          onSubmit={handleNewFolderSubmit}
                          onCancel={handleNewFolderCancel}
                        />
                      )}
                    </Fragment>
                  );
                }

                if (row.kind === "recipe") {
                  const { recipe, depth } = row;
                  const isExpanded = !collapsedRecipes.has(recipe.id);
                  const isSelected = selectedRecipeIds.has(recipe.id);
                  const hasVersions = recipe.versions.length > 0;
                  const startButton = {
                    label: "▶ Start",
                    onSelect: () => {
                      const latest = latestVersion(recipe);
                      if (latest !== undefined) startSession(recipe.id, latest.id);
                    },
                    ariaLabel: `Start session for ${recipe.title}`,
                  } as const;
                  const editButton = {
                    label: "🖊️ Edit",
                    onSelect: () => editRecipe(recipe),
                    ariaLabel: `Edit recipe ${recipe.title}`,
                  } as const;
                  const [defaultButton, others] = hasVersions
                    ? ([startButton, [editButton]] as const)
                    : ([editButton, []] as const);
                  return (
                    <tr
                      key={`recipe-${recipe.id}`}
                      className={`bulk-recipe-editor-row bulk-recipe-editor-row--recipe${isSelected ? " bulk-recipe-editor-row--selected" : ""}`}
                    >
                      <td className="bulk-recipe-editor-td bulk-recipe-editor-td--select">
                        <input
                          type="checkbox"
                          checked={isSelected}
                          onChange={() => toggleRecipeSelect(recipe.id)}
                          id={`bulk-recipe-editor-select-${recipe.id}`}
                          aria-label={`Select recipe ${recipe.title}`}
                        />
                      </td>
                      <td
                        className="bulk-recipe-editor-td bulk-recipe-editor-td--name"
                        data-depth={depth}
                      >
                        <div className="bulk-recipe-editor-td-name-inner">
                          {hasVersions ? (
                            <button
                              type="button"
                              className="bulk-recipe-editor-expand-btn"
                              onClick={() => toggleRecipeExpand(recipe.id)}
                              aria-expanded={isExpanded}
                              aria-label={`${isExpanded ? "Collapse" : "Expand"} versions of ${recipe.title}`}
                            >
                              <span className="bulk-recipe-editor-expand-icon" aria-hidden>
                                {isExpanded ? "▼" : "▶"}
                              </span>
                            </button>
                          ) : (
                            <span className="bulk-recipe-editor-expand-spacer" aria-hidden />
                          )}
                          <span className="bulk-recipe-editor-name">{recipe.title}</span>
                          {recipe.subtitle !== undefined && (
                            <span className="bulk-recipe-editor-subtitle">{recipe.subtitle}</span>
                          )}
                        </div>
                      </td>
                      <td className="bulk-recipe-editor-td bulk-recipe-editor-td--date">
                        {new Date(recipe.created_at).toLocaleDateString()}
                      </td>
                      <td className="bulk-recipe-editor-td bulk-recipe-editor-td--date">
                        {new Date(recipe.updated_at).toLocaleDateString()}
                      </td>
                      <td className="bulk-recipe-editor-td bulk-recipe-editor-td--actions">
                        <ButtonMenu
                          defaultButton={defaultButton}
                          buttons={others}
                          menuLabel={`More actions for recipe ${recipe.title}`}
                          hideDefault={isMobileView}
                          icon="☰"
                        />
                      </td>
                    </tr>
                  );
                }

                // version row
                const { version, recipeId, depth } = row;
                const versionLabel = version.description || "Untitled version";
                const recipeTitle = recipes.find((r) => r.id === recipeId)?.title ?? "";
                const recipeSelected = selectedRecipeIds.has(recipeId);
                const versionSelected = recipeSelected || selectedVersionIds.has(version.id);
                return (
                  <tr
                    key={`version-${version.id}`}
                    className={`bulk-recipe-editor-row bulk-recipe-editor-row--version${versionSelected ? " bulk-recipe-editor-row--selected" : ""}`}
                  >
                    <td className="bulk-recipe-editor-td bulk-recipe-editor-td--select">
                      <input
                        type="checkbox"
                        checked={versionSelected}
                        disabled={recipeSelected}
                        onChange={() => toggleVersionSelect(version.id)}
                        id={`bulk-recipe-editor-select-version-${version.id}`}
                        aria-label={`Select version ${versionLabel} of ${recipeTitle}`}
                      />
                    </td>
                    <td
                      className="bulk-recipe-editor-td bulk-recipe-editor-td--name"
                      data-depth={depth}
                    >
                      <div className="bulk-recipe-editor-td-name-inner">
                        <span className="bulk-recipe-editor-expand-spacer" aria-hidden />
                        <span className="bulk-recipe-editor-version-desc">
                          {version.description !== "" ? (
                            version.description
                          ) : (
                            <em>Untitled version</em>
                          )}
                        </span>
                      </div>
                    </td>
                    <td className="bulk-recipe-editor-td bulk-recipe-editor-td--date">
                      {new Date(version.created_at).toLocaleDateString()}
                    </td>
                    <td className="bulk-recipe-editor-td bulk-recipe-editor-td--date">—</td>
                    <td className="bulk-recipe-editor-td bulk-recipe-editor-td--actions">
                      <ButtonMenu
                        defaultButton={{
                          label: "▶ Start",
                          onSelect: () => startSession(recipeId, version.id),
                          ariaLabel: `Start session for version ${version.description || "Untitled version"}`,
                        }}
                        buttons={[
                          {
                            label: "🖊️ Edit",
                            onSelect: () => navigate(`/recipes/${recipeId}/v/${version.id}`),
                          },
                        ]}
                        menuLabel={`More actions for version ${version.description || "Untitled version"}`}
                        hideDefault={isMobileView}
                      />
                    </td>
                  </tr>
                );
              })
            ))}
        </tbody>
      </table>
    </main>
  );
}

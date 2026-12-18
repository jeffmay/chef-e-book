import {
  createRecipe,
  exportRecipes,
  getRecipes,
  parseRecipeBookExport,
  serializeRecipeBookExport,
  createRecipeFolder,
  DEFAULT_VERSION_DESCRIPTION,
  deleteRecipe,
  deleteRecipeFolder,
  deleteRecipeVersions,
  getRecipeFoldersFlat,
  getRecipeLabels,
  getSessions,
  putRecipeFolder,
  findOrCreateRecipeLabelByName,
  randomId,
  fixedId,
  IngredientId,
  RecipeFolderId,
  SectionItemId,
  RecipeVersionId,
  saveRecipe,
  updateRecipeFolder,
} from "@recipe-book/shared";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createElement, type ReactNode } from "react";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as Y from "yjs";
import { BookDocContext } from "../../contexts/docContext.ts";
import { flushAsyncEffects, seedKitchenwareFromCsv } from "../../testUtils.ts";
import { BulkRecipeEditorPage } from "../BulkRecipeEditorPage.tsx";
import { BULK_RECIPE_VIEW_KEY } from "../bulkRecipeViewState.ts";

const mockDownload = vi.hoisted(() => vi.fn());
vi.mock("../../utils/downloadTextFile.ts", () => ({ downloadTextFile: mockDownload }));

/** The file the page last asked to download: its name, and its text read back as an export. */
function downloaded() {
  const [filename, text] = mockDownload.mock.calls.at(-1) ?? [];
  const parsed = parseRecipeBookExport(String(text));
  if (!parsed.ok) throw new Error(parsed.error);
  return { filename: String(filename), text: String(text), book: parsed.value };
}

const MOCK_CSV = `Unique ID,Type,Description,Default Measurement Type,Labels
------butter,ingredient,Butter,volume,fat+solid
`;

const mockNavigate = vi.fn();

vi.mock("react-router", async (importOriginal) => {
  const actual = await importOriginal();
  return { ...(actual as object), useNavigate: () => mockNavigate };
});

function makeWrapper(bookDoc: Y.Doc) {
  return function Wrapper({ children }: { children: ReactNode }) {
    return createElement(
      MemoryRouter,
      null,
      createElement(
        BookDocContext.Provider,
        { value: { doc: bookDoc, whenSynced: Promise.resolve() } },
        children,
      ),
    );
  };
}

let bookDoc: Y.Doc;

beforeEach(() => {
  // The tree's expand/collapse state persists in localStorage, so it must not leak between tests.
  localStorage.clear();
  bookDoc = new Y.Doc();
  seedKitchenwareFromCsv(bookDoc, MOCK_CSV);
  mockNavigate.mockClear();
});

afterEach(() => {
  // The mobile-view tests stub matchMedia; it must not leak into later tests.
  vi.unstubAllGlobals();
});

function setup() {
  return render(<BulkRecipeEditorPage />, {
    wrapper: makeWrapper(bookDoc),
  });
}

describe("BulkRecipeEditorPage — empty state", () => {
  it("renders the Recipes heading", async () => {
    setup();
    await flushAsyncEffects();
    expect(screen.getByRole("heading", { name: "Recipes" })).toBeInTheDocument();
  });

  it("shows the + New recipe button", async () => {
    setup();
    await flushAsyncEffects();
    expect(screen.getByRole("button", { name: "New Recipe" })).toBeInTheDocument();
  });

  it("shows empty state when no recipes exist", async () => {
    setup();
    await flushAsyncEffects();
    expect(screen.getByText(/No recipes yet/i)).toBeInTheDocument();
  });

  it("+ New recipe navigates to /recipes/new", async () => {
    setup();
    await userEvent.click(screen.getByRole("button", { name: "New Recipe" }));
    expect(mockNavigate).toHaveBeenCalledWith("/recipes/new");
  });
});

describe("BulkRecipeEditorPage — recipe rows", () => {
  it("shows recipe title in the table", async () => {
    createRecipe(bookDoc, {
      title: "Banana Bread",
      description: DEFAULT_VERSION_DESCRIPTION,
    });
    setup();
    await flushAsyncEffects();
    expect(screen.getByText("Banana Bread")).toBeInTheDocument();
  });

  it("shows created and updated dates", async () => {
    createRecipe(bookDoc, { title: "Pasta", description: DEFAULT_VERSION_DESCRIPTION });
    setup();
    await flushAsyncEffects();
    const today = new Date().toLocaleDateString();
    const dateCells = screen.getAllByText(today);
    expect(dateCells.length).toBeGreaterThanOrEqual(2);
  });

  it("Edit in the recipe row menu navigates to the latest version", async () => {
    const recipe = createRecipe(bookDoc, {
      title: "Soup",
      description: DEFAULT_VERSION_DESCRIPTION,
    });
    const latestVersionId = recipe.versions.at(-1)?.id;
    setup();
    await userEvent.click(screen.getByRole("button", { name: "More actions for recipe Soup" }));
    await userEvent.click(await screen.findByRole("menuitem", { name: "🖊️ Edit" }));
    expect(mockNavigate).toHaveBeenCalledWith(`/recipes/${recipe.id}/v/${latestVersionId}`);
  });

  it("shows table with recipe rows when recipes exist", async () => {
    createRecipe(bookDoc, { title: "Pizza", description: DEFAULT_VERSION_DESCRIPTION });
    setup();
    await flushAsyncEffects();
    expect(screen.getByRole("table", { name: "Recipe list" })).toBeInTheDocument();
  });
});

describe("BulkRecipeEditorPage — mobile view", () => {
  function stubMobileView(): void {
    vi.stubGlobal(
      "matchMedia",
      vi.fn(() => ({
        matches: true,
        media: "(max-width: 600px)",
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      })),
    );
  }

  it("folds the recipe row default action into the menu (chevron only)", async () => {
    stubMobileView();
    createRecipe(bookDoc, { title: "Gumbo", description: DEFAULT_VERSION_DESCRIPTION });
    setup();
    await flushAsyncEffects();

    // The default "Start" button is not shown as a standalone button in mobile view.
    expect(
      screen.queryByRole("button", { name: "Start session for Gumbo" }),
    ).not.toBeInTheDocument();

    // Its action is available inside the actions menu instead, above Edit.
    await userEvent.click(screen.getByRole("button", { name: "More actions for recipe Gumbo" }));
    expect(screen.getByRole("menuitem", { name: "▶ Start" })).toBeInTheDocument();
    expect(screen.getByRole("menuitem", { name: "🖊️ Edit" })).toBeInTheDocument();
  });

  it("keeps the default action visible on wider screens", async () => {
    // No mobile matchMedia stub — useMobileView falls back to desktop.
    createRecipe(bookDoc, { title: "Gumbo", description: DEFAULT_VERSION_DESCRIPTION });
    setup();
    await flushAsyncEffects();
    expect(screen.getByRole("button", { name: "Start session for Gumbo" })).toBeInTheDocument();
  });
});

describe("BulkRecipeEditorPage — expand/collapse", () => {
  it("shows recipe versions without expanding, because rows start expanded", async () => {
    const recipe = createRecipe(bookDoc, {
      title: "Cake",
      description: DEFAULT_VERSION_DESCRIPTION,
    });
    const version = recipe.versions[0];
    setup();
    await flushAsyncEffects();
    expect(screen.getByText(DEFAULT_VERSION_DESCRIPTION)).toBeInTheDocument();
    expect(
      screen.getByRole("button", {
        name: `Start session for version ${version?.description || DEFAULT_VERSION_DESCRIPTION}`,
      }),
    ).toBeInTheDocument();
  });

  it("version row menu Edit navigates to the specific version", async () => {
    const recipe = createRecipe(bookDoc, {
      title: "Cake",
      description: DEFAULT_VERSION_DESCRIPTION,
    });
    const version = recipe.versions[0];
    setup();
    await userEvent.click(
      screen.getByRole("button", {
        name: `More actions for version ${version?.description || DEFAULT_VERSION_DESCRIPTION}`,
      }),
    );
    await userEvent.click(await screen.findByRole("menuitem", { name: "🖊️ Edit" }));
    expect(mockNavigate).toHaveBeenCalledWith(`/recipes/${recipe.id}/v/${version?.id}`);
  });

  it("collapses and re-expands recipe versions", async () => {
    createRecipe(bookDoc, { title: "Pie", description: DEFAULT_VERSION_DESCRIPTION });
    setup();
    await userEvent.click(screen.getByRole("button", { name: "Collapse versions of Pie" }));
    expect(screen.queryByText(DEFAULT_VERSION_DESCRIPTION)).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Expand versions of Pie" }));
    expect(screen.getByText(DEFAULT_VERSION_DESCRIPTION)).toBeInTheDocument();
  });
});

describe("BulkRecipeEditorPage — folder rows", () => {
  it("shows folder in the table", async () => {
    createRecipeFolder(bookDoc, "Desserts");
    setup();
    await flushAsyncEffects();
    expect(screen.getByText("Desserts")).toBeInTheDocument();
  });

  it("lists folders that are each other's parent, and their recipes", async () => {
    const soups = createRecipeFolder(bookDoc, "Soups");
    const stews = createRecipeFolder(bookDoc, "Stews", soups.id);
    // What merging two devices' moves can leave behind: each folder inside the other.
    updateRecipeFolder(bookDoc, { ...soups, parent_folder_id: stews.id });
    for (const [title, folder] of [
      ["Minestrone", soups],
      ["Goulash", stews],
    ] as const) {
      createRecipe(bookDoc, {
        title,
        parent_folder_id: folder.id,
        description: DEFAULT_VERSION_DESCRIPTION,
      });
    }
    setup();
    await flushAsyncEffects();
    for (const name of ["Soups", "Stews", "Minestrone", "Goulash"]) {
      expect(screen.getByText(name)).toBeInTheDocument();
    }
  });

  it("shows recipes inside a folder without expanding, because folders start expanded", async () => {
    const folder = createRecipeFolder(bookDoc, "Mains");
    createRecipe(bookDoc, {
      title: "Roast Chicken",
      parent_folder_id: folder.id,
      description: DEFAULT_VERSION_DESCRIPTION,
    });
    setup();
    await flushAsyncEffects();
    expect(screen.getByText("Roast Chicken")).toBeInTheDocument();
  });

  it("collapses and re-expands a folder", async () => {
    const folder = createRecipeFolder(bookDoc, "Soups");
    createRecipe(bookDoc, {
      title: "Tomato Soup",
      parent_folder_id: folder.id,
      description: DEFAULT_VERSION_DESCRIPTION,
    });
    setup();
    await userEvent.click(screen.getByRole("button", { name: "Collapse folder Soups" }));
    expect(screen.queryByText("Tomato Soup")).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Expand folder Soups" }));
    expect(screen.getByText("Tomato Soup")).toBeInTheDocument();
  });

  it("shows a folder created after the view state was stored as expanded", async () => {
    createRecipeFolder(bookDoc, "Soups");
    const { unmount } = setup();
    // Collapse an unrelated folder so a view state exists in localStorage.
    await userEvent.click(screen.getByRole("button", { name: "Collapse folder Soups" }));
    unmount();

    const folder = createRecipeFolder(bookDoc, "Stews");
    createRecipe(bookDoc, {
      title: "Beef Stew",
      parent_folder_id: folder.id,
      description: DEFAULT_VERSION_DESCRIPTION,
    });
    setup();
    await flushAsyncEffects();
    expect(screen.getByText("Beef Stew")).toBeInTheDocument();
  });
});

describe("BulkRecipeEditorPage — collapse/expand all below", () => {
  function seedTree() {
    const soups = createRecipeFolder(bookDoc, "Soups");
    const stews = createRecipeFolder(bookDoc, "Stews", soups.id);
    const desserts = createRecipeFolder(bookDoc, "Desserts");
    createRecipe(bookDoc, {
      title: "Tomato Soup",
      parent_folder_id: soups.id,
      description: "Soup version",
    });
    createRecipe(bookDoc, {
      title: "Beef Stew",
      parent_folder_id: stews.id,
      description: "Stew version",
    });
    createRecipe(bookDoc, {
      title: "Cake",
      parent_folder_id: desserts.id,
      description: "Cake version",
    });
  }

  const collapseRoot = () => screen.getByRole("button", { name: "Collapse all below Recipes" });
  const expandRoot = () => screen.getByRole("button", { name: "Expand all below Recipes" });
  const collapseSoups = () =>
    screen.getByRole("button", { name: "Collapse all below folder Soups" });
  const expandSoups = () => screen.getByRole("button", { name: "Expand all below folder Soups" });

  it("offers Collapse all while rows below are open, since the tree starts expanded", async () => {
    seedTree();
    setup();
    await flushAsyncEffects();
    expect(collapseRoot()).toBeInTheDocument();
    expect(collapseSoups()).toBeInTheDocument();
  });

  it("puts the icon in the row's Name cell", async () => {
    seedTree();
    setup();
    await flushAsyncEffects();
    const nameCell = collapseSoups().closest("td");
    expect(nameCell).toHaveClass("bulk-recipe-editor-td--name");
    expect(within(nameCell as HTMLElement).getByText("Soups")).toBeInTheDocument();
  });

  it("no longer lists collapse or expand in the folder menus", async () => {
    seedTree();
    setup();
    await userEvent.click(screen.getByRole("button", { name: "New item in folder Soups" }));
    expect(await screen.findByRole("menuitem", { name: "📂 Folder" })).toBeInTheDocument();
    expect(screen.queryByRole("menuitem", { name: /Collapse all|Expand all/ })).toBeNull();
  });

  it("a folder's icon hides its recipes' versions and collapses its subfolders", async () => {
    seedTree();
    setup();
    await userEvent.click(collapseSoups());
    // The folder stays open, so its recipe shows, but its versions are hidden.
    expect(screen.getByText("Tomato Soup")).toBeInTheDocument();
    expect(screen.queryByText("Soup version")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Expand versions of Tomato Soup" })).toBeVisible();
    // The subfolder is collapsed, so its recipe is hidden.
    expect(screen.getByRole("button", { name: "Expand folder Stews" })).toBeInTheDocument();
    expect(screen.queryByText("Beef Stew")).not.toBeInTheDocument();
  });

  it("leaves rows outside the folder alone", async () => {
    seedTree();
    setup();
    await userEvent.click(collapseSoups());
    expect(screen.getByText("Cake version")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Collapse folder Desserts" })).toBeInTheDocument();
  });

  it("the root's icon collapses every folder and recipe but keeps the root open", async () => {
    seedTree();
    setup();
    await userEvent.click(collapseRoot());
    expect(screen.getByRole("button", { name: "Collapse Recipes folder" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Expand folder Soups" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Expand folder Desserts" })).toBeInTheDocument();
    expect(screen.queryByText("Tomato Soup")).not.toBeInTheDocument();
  });

  it("turns into Expand all once everything below is collapsed", async () => {
    seedTree();
    setup();
    await userEvent.click(collapseSoups());
    expect(expandSoups()).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Collapse all below folder Soups" })).toBeNull();
    // Desserts was not touched, so the root still has something open to collapse.
    expect(collapseRoot()).toBeInTheDocument();
  });

  it("a second press expands everything below, versions included", async () => {
    seedTree();
    setup();
    await userEvent.click(collapseSoups());
    await userEvent.click(expandSoups());
    expect(screen.getByText("Soup version")).toBeInTheDocument();
    expect(screen.getByText("Beef Stew")).toBeInTheDocument();
    expect(screen.getByText("Stew version")).toBeInTheDocument();
    expect(collapseSoups()).toBeInTheDocument();
  });

  it("offers Expand all on a collapsed folder, and pressing it opens the folder", async () => {
    seedTree();
    setup();
    await userEvent.click(screen.getByRole("button", { name: "Collapse folder Soups" }));
    expect(screen.queryByText("Tomato Soup")).not.toBeInTheDocument();
    await userEvent.click(expandSoups());
    expect(screen.getByRole("button", { name: "Collapse folder Soups" })).toBeInTheDocument();
    expect(screen.getByText("Tomato Soup")).toBeInTheDocument();
    expect(screen.getByText("Soup version")).toBeInTheDocument();
  });

  it("Expand all on a folder leaves rows outside it collapsed", async () => {
    seedTree();
    setup();
    await userEvent.click(collapseRoot());
    await userEvent.click(expandSoups());
    expect(screen.getByRole("button", { name: "Expand folder Desserts" })).toBeInTheDocument();
    expect(screen.queryByText("Cake")).not.toBeInTheDocument();
  });

  it("the root's icon expands a collapsed root and everything below it", async () => {
    seedTree();
    setup();
    await userEvent.click(collapseRoot());
    await userEvent.click(screen.getByRole("button", { name: "Collapse Recipes folder" }));
    expect(screen.queryByText("Soups")).not.toBeInTheDocument();
    await userEvent.click(expandRoot());
    expect(screen.getByRole("button", { name: "Collapse Recipes folder" })).toBeInTheDocument();
    expect(screen.getByText("Soup version")).toBeInTheDocument();
    expect(screen.getByText("Stew version")).toBeInTheDocument();
    expect(screen.getByText("Cake version")).toBeInTheDocument();
  });

  it("shows no icon on a folder with nothing below it", async () => {
    createRecipeFolder(bookDoc, "Empty");
    setup();
    await flushAsyncEffects();
    expect(screen.queryByRole("button", { name: /all below folder Empty/ })).toBeNull();
  });

  it("shows no icon on the root of an empty book", async () => {
    setup();
    await flushAsyncEffects();
    expect(screen.queryByRole("button", { name: /all below Recipes/ })).toBeNull();
  });

  it("ignores a recipe with no versions, which has nothing to collapse", async () => {
    const folder = createRecipeFolder(bookDoc, "Drafts");
    const recipe = createRecipe(bookDoc, {
      title: "Blank",
      parent_folder_id: folder.id,
      description: "Only version",
    });
    const version = recipe.versions[0];
    if (version === undefined) throw new Error("expected a first version");
    act(() => {
      deleteRecipeVersions(bookDoc, [{ recipe_id: recipe.id, version_id: version.id }]);
    });
    setup();
    await flushAsyncEffects();
    expect(screen.queryByRole("button", { name: /all below folder Drafts/ })).toBeNull();
  });

  it("persists the collapsed state across a reload", async () => {
    seedTree();
    const { unmount } = setup();
    await userEvent.click(collapseRoot());
    unmount();
    setup();
    await flushAsyncEffects();
    expect(screen.getByRole("button", { name: "Expand folder Soups" })).toBeInTheDocument();
    expect(expandRoot()).toBeInTheDocument();
  });
});

describe("BulkRecipeEditorPage — selection", () => {
  it("checkbox selects a recipe", async () => {
    createRecipe(bookDoc, { title: "Tacos", description: DEFAULT_VERSION_DESCRIPTION });
    setup();
    await userEvent.click(screen.getByRole("checkbox", { name: "Select recipe Tacos" }));
    expect(screen.getByText("1 selected")).toBeInTheDocument();
  });

  it("shows bulk action bar when recipe is selected", async () => {
    createRecipe(bookDoc, { title: "Tacos", description: DEFAULT_VERSION_DESCRIPTION });
    setup();
    await userEvent.click(screen.getByRole("checkbox", { name: "Select recipe Tacos" }));
    expect(screen.getByRole("region", { name: "Recipe bulk actions" })).toBeInTheDocument();
  });

  it("Clear button deselects all", async () => {
    createRecipe(bookDoc, { title: "Tacos", description: DEFAULT_VERSION_DESCRIPTION });
    setup();
    await userEvent.click(screen.getByRole("checkbox", { name: "Select recipe Tacos" }));
    await userEvent.click(screen.getByRole("button", { name: "Clear" }));
    expect(screen.queryByText("1 selected")).not.toBeInTheDocument();
  });

  it("select-all checkbox selects all recipes", async () => {
    createRecipe(bookDoc, { title: "A", description: DEFAULT_VERSION_DESCRIPTION });
    createRecipe(bookDoc, { title: "B", description: DEFAULT_VERSION_DESCRIPTION });
    setup();
    await userEvent.click(screen.getByRole("checkbox", { name: "Select all recipes" }));
    expect(screen.getByText("2 selected")).toBeInTheDocument();
  });
});

describe("BulkRecipeEditorPage — delete", () => {
  it("shows delete confirmation dialog", async () => {
    createRecipe(bookDoc, { title: "Burgers", description: DEFAULT_VERSION_DESCRIPTION });
    setup();
    await userEvent.click(screen.getByRole("checkbox", { name: "Select recipe Burgers" }));
    await userEvent.click(screen.getByRole("button", { name: "Delete selected recipes" }));
    expect(screen.getByRole("dialog", { name: "Confirm delete recipes" })).toBeInTheDocument();
  });

  it("confirming delete removes the recipe", async () => {
    createRecipe(bookDoc, { title: "Burgers", description: DEFAULT_VERSION_DESCRIPTION });
    setup();
    await userEvent.click(screen.getByRole("checkbox", { name: "Select recipe Burgers" }));
    await userEvent.click(screen.getByRole("button", { name: "Delete selected recipes" }));
    await userEvent.click(screen.getByRole("button", { name: "Confirm delete" }));
    expect(screen.queryByText("Burgers")).not.toBeInTheDocument();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("tells the user the delete can be undone, not that it cannot", async () => {
    createRecipe(bookDoc, { title: "Burgers", description: DEFAULT_VERSION_DESCRIPTION });
    setup();
    await userEvent.click(screen.getByRole("checkbox", { name: "Select recipe Burgers" }));
    await userEvent.click(screen.getByRole("button", { name: "Delete selected recipes" }));
    const dialog = screen.getByRole("dialog", { name: "Confirm delete recipes" });
    expect(within(dialog).getByText(/bring it back with Undo/)).toBeInTheDocument();
    expect(within(dialog).queryByText(/cannot be undone/)).not.toBeInTheDocument();
  });

  it("cancelling delete keeps the recipe", async () => {
    createRecipe(bookDoc, { title: "Burgers", description: DEFAULT_VERSION_DESCRIPTION });
    setup();
    await userEvent.click(screen.getByRole("checkbox", { name: "Select recipe Burgers" }));
    await userEvent.click(screen.getByRole("button", { name: "Delete selected recipes" }));
    await userEvent.click(screen.getByRole("button", { name: "Cancel delete" }));
    expect(screen.getByText("Burgers")).toBeInTheDocument();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });
});

/** A recipe whose versions are described `descriptions[0]`, `descriptions[1]`, … (oldest first). */
function createRecipeWithVersions(title: string, descriptions: readonly string[]) {
  const [first = DEFAULT_VERSION_DESCRIPTION, ...later] = descriptions;
  const recipe = createRecipe(bookDoc, { title, description: first });
  for (const description of later) {
    saveRecipe(bookDoc, recipe.id, {
      title,
      version: {
        id: randomId(RecipeVersionId),
        recipe_id: recipe.id,
        description,
        ingredients: [],
        sections: [],
        created_at: Date.now(),
      },
      create_new_version: true,
    });
  }
  return recipe;
}

function versionDescriptions(title: string): string[] {
  const recipe = getRecipes(bookDoc).find((r) => r.title === title);
  return recipe?.versions.map((v) => v.description) ?? [];
}

describe("BulkRecipeEditorPage — delete versions", () => {
  it("gives every version row a checkbox that opens the bulk bar", async () => {
    createRecipeWithVersions("Cake", ["Draft", "Final"]);
    setup();
    await flushAsyncEffects();
    expect(screen.queryByRole("region", { name: "Recipe bulk actions" })).not.toBeInTheDocument();

    await userEvent.click(screen.getByRole("checkbox", { name: "Select version Draft of Cake" }));
    expect(screen.getByRole("region", { name: "Recipe bulk actions" })).toBeInTheDocument();
    expect(screen.getByText("1 version selected")).toBeInTheDocument();
    // No recipe is selected, so there is nothing to export or merge.
    expect(screen.queryByText(/^\d+ selected$/)).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Export selected recipes" })).toBeNull();
  });

  it("deletes only the ticked version on confirm", async () => {
    createRecipeWithVersions("Cake", ["Draft", "Final"]);
    setup();
    await flushAsyncEffects();

    await userEvent.click(screen.getByRole("checkbox", { name: "Select version Draft of Cake" }));
    await userEvent.click(screen.getByRole("button", { name: "Delete selected versions" }));
    const dialog = screen.getByRole("dialog", { name: "Confirm delete versions" });
    expect(within(dialog).getByText("Delete 1 version?")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Confirm delete" }));

    expect(versionDescriptions("Cake")).toEqual(["Final"]);
    expect(screen.queryByText("Draft")).not.toBeInTheDocument();
    expect(screen.getByText("Final")).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "Recipe bulk actions" })).not.toBeInTheDocument();
  });

  it("keeps the versions when the confirmation is cancelled", async () => {
    createRecipeWithVersions("Cake", ["Draft", "Final"]);
    setup();
    await flushAsyncEffects();

    await userEvent.click(screen.getByRole("checkbox", { name: "Select version Draft of Cake" }));
    await userEvent.click(screen.getByRole("button", { name: "Delete selected versions" }));
    await userEvent.click(screen.getByRole("button", { name: "Cancel delete" }));

    expect(versionDescriptions("Cake")).toEqual(["Draft", "Final"]);
    expect(screen.getByText("1 version selected")).toBeInTheDocument();
  });

  it("deletes versions of several recipes at once", async () => {
    createRecipeWithVersions("Cake", ["Draft", "Final"]);
    createRecipeWithVersions("Pie", ["Draft", "Final"]);
    setup();
    await flushAsyncEffects();

    await userEvent.click(screen.getByRole("checkbox", { name: "Select version Draft of Cake" }));
    await userEvent.click(screen.getByRole("checkbox", { name: "Select version Final of Pie" }));
    expect(screen.getByText("2 versions selected")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Delete selected versions" }));
    await userEvent.click(screen.getByRole("button", { name: "Confirm delete" }));

    expect(versionDescriptions("Cake")).toEqual(["Final"]);
    expect(versionDescriptions("Pie")).toEqual(["Draft"]);
  });

  it("warns when a recipe would be left with no versions, and keeps the recipe", async () => {
    createRecipeWithVersions("Cake", ["Draft", "Final"]);
    setup();
    await flushAsyncEffects();

    await userEvent.click(screen.getByRole("checkbox", { name: "Select version Draft of Cake" }));
    await userEvent.click(screen.getByRole("checkbox", { name: "Select version Final of Cake" }));
    await userEvent.click(screen.getByRole("button", { name: "Delete selected versions" }));
    const dialog = screen.getByRole("dialog");
    expect(within(dialog).getByText(/1 recipe will be left with no versions/)).toBeInTheDocument();
    expect(within(dialog).getByText("Cake")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Confirm delete" }));

    expect(getRecipes(bookDoc).map((r) => r.title)).toEqual(["Cake"]);
    expect(versionDescriptions("Cake")).toEqual([]);
  });

  it("does not warn when some versions remain", async () => {
    createRecipeWithVersions("Cake", ["Draft", "Final"]);
    setup();
    await flushAsyncEffects();
    await userEvent.click(screen.getByRole("checkbox", { name: "Select version Draft of Cake" }));
    await userEvent.click(screen.getByRole("button", { name: "Delete selected versions" }));
    expect(screen.queryByText(/left with no versions/)).not.toBeInTheDocument();
  });

  it("shows a ticked recipe's versions as ticked and locked, since they go with it", async () => {
    createRecipeWithVersions("Cake", ["Draft", "Final"]);
    setup();
    await flushAsyncEffects();

    await userEvent.click(screen.getByRole("checkbox", { name: "Select recipe Cake" }));
    const draft = screen.getByRole("checkbox", { name: "Select version Draft of Cake" });
    expect(draft).toBeChecked();
    expect(draft).toBeDisabled();
  });

  it("deletes a ticked recipe and a ticked version of another recipe together", async () => {
    createRecipeWithVersions("Cake", ["Draft", "Final"]);
    createRecipeWithVersions("Pie", ["Draft", "Final"]);
    setup();
    await flushAsyncEffects();

    await userEvent.click(screen.getByRole("checkbox", { name: "Select recipe Cake" }));
    await userEvent.click(screen.getByRole("checkbox", { name: "Select version Draft of Pie" }));
    expect(screen.getByText("1 selected")).toBeInTheDocument();
    expect(screen.getByText("1 version selected")).toBeInTheDocument();
    await userEvent.click(
      screen.getByRole("button", { name: "Delete selected recipes and versions" }),
    );
    expect(screen.getByText("Delete 1 recipe and 1 version?")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Confirm delete" }));

    expect(getRecipes(bookDoc).map((r) => r.title)).toEqual(["Pie"]);
    expect(versionDescriptions("Pie")).toEqual(["Final"]);
  });

  it("does not count the versions of a ticked recipe as separate deletions", async () => {
    createRecipeWithVersions("Cake", ["Draft", "Final"]);
    setup();
    await flushAsyncEffects();

    await userEvent.click(screen.getByRole("checkbox", { name: "Select version Draft of Cake" }));
    await userEvent.click(screen.getByRole("checkbox", { name: "Select recipe Cake" }));
    expect(screen.queryByText(/versions? selected/)).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Delete selected recipes" }));
    expect(screen.getByText("Delete 1 recipe?")).toBeInTheDocument();
  });

  it("clearing the selection clears ticked versions too", async () => {
    createRecipeWithVersions("Cake", ["Draft", "Final"]);
    setup();
    await flushAsyncEffects();
    await userEvent.click(screen.getByRole("checkbox", { name: "Select version Draft of Cake" }));
    await userEvent.click(screen.getByRole("button", { name: "Clear" }));
    expect(screen.queryByRole("region", { name: "Recipe bulk actions" })).not.toBeInTheDocument();
    expect(
      screen.getByRole("checkbox", { name: "Select version Draft of Cake" }),
    ).not.toBeChecked();
  });
});

describe("BulkRecipeEditorPage — delete recipe labels", () => {
  function createLabelledRecipes() {
    const dinner = findOrCreateRecipeLabelByName(bookDoc, "category:dinner");
    const lunch = findOrCreateRecipeLabelByName(bookDoc, "category:lunch");
    if (dinner === undefined || lunch === undefined) throw new Error("labels not created");
    createRecipe(bookDoc, { title: "Stew", description: "v1", labels: [dinner, lunch] });
    createRecipe(bookDoc, { title: "Soup", description: "v1", labels: [dinner] });
    return { dinner, lunch };
  }

  async function tickLabel(name: string) {
    await userEvent.click(screen.getByRole("checkbox", { name: `Select recipe label ${name}` }));
  }

  it("shows no recipe label panel while the book has none", async () => {
    createRecipe(bookDoc, { title: "Toast", description: "v1" });
    setup();
    await flushAsyncEffects();
    expect(screen.queryByRole("button", { name: /Recipe labels/ })).not.toBeInTheDocument();
  });

  it("deletes the chosen label and takes it off every recipe that carries it", async () => {
    const { lunch } = createLabelledRecipes();
    setup();
    await flushAsyncEffects();

    await userEvent.click(screen.getByRole("button", { name: /Recipe labels/ }));
    await tickLabel("category:dinner");
    await userEvent.click(screen.getByRole("button", { name: "Delete selected recipe labels" }));
    const dialog = screen.getByRole("dialog", { name: "Confirm delete recipe labels" });
    expect(within(dialog).getByText(/2 recipes will lose this label/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Confirm delete" }));

    expect(getRecipeLabels(bookDoc).map((l) => l.id)).toEqual([lunch]);
    const labelsByTitle = Object.fromEntries(getRecipes(bookDoc).map((r) => [r.title, r.labels]));
    expect(labelsByTitle["Stew"]).toEqual([lunch]);
    expect(labelsByTitle["Soup"]).toBeUndefined();
    expect(getRecipes(bookDoc).map((r) => r.title)).toEqual(
      expect.arrayContaining(["Stew", "Soup"]),
    );
    expect(
      screen.queryByRole("checkbox", { name: "Select recipe label category:dinner" }),
    ).toBeNull();
  });

  it("leaves the labels and recipes alone when the confirmation is cancelled", async () => {
    createLabelledRecipes();
    setup();
    await flushAsyncEffects();

    await userEvent.click(screen.getByRole("button", { name: /Recipe labels/ }));
    await tickLabel("category:dinner");
    await userEvent.click(screen.getByRole("button", { name: "Delete selected recipe labels" }));
    await userEvent.click(screen.getByRole("button", { name: "Cancel delete" }));

    expect(getRecipeLabels(bookDoc)).toHaveLength(2);
    expect(getRecipes(bookDoc).find((r) => r.title === "Soup")?.labels).toHaveLength(1);
  });

  it("does not disturb the recipe selection and its bulk bar", async () => {
    createLabelledRecipes();
    setup();
    await flushAsyncEffects();
    await userEvent.click(screen.getByRole("checkbox", { name: "Select recipe Stew" }));
    await userEvent.click(screen.getByRole("button", { name: /Recipe labels/ }));
    await tickLabel("category:lunch");

    expect(screen.getByRole("region", { name: "Recipe bulk actions" })).toBeInTheDocument();
    expect(screen.getByRole("region", { name: "Recipe label bulk actions" })).toBeInTheDocument();
  });
});

describe("BulkRecipeEditorPage — delete folders", () => {
  /** Pantry > Baking (Cake, Bread), Soups (Stew); Dinner is empty. */
  function seedFolders() {
    const pantry = createRecipeFolder(bookDoc, "Pantry");
    const baking = createRecipeFolder(bookDoc, "Baking", pantry.id);
    const soups = createRecipeFolder(bookDoc, "Soups", pantry.id);
    const dinner = createRecipeFolder(bookDoc, "Dinner");
    for (const [title, folder] of [
      ["Cake", baking],
      ["Bread", baking],
      ["Stew", soups],
    ] as const) {
      createRecipe(bookDoc, { title, description: "v1", parent_folder_id: folder.id });
    }
    return { pantry, baking, soups, dinner };
  }

  const folderNames = () =>
    getRecipeFoldersFlat(bookDoc)
      .map((f) => f.name)
      .sort();
  const recipeParent = (title: string) =>
    getRecipes(bookDoc).find((r) => r.title === title)?.parent_folder_id;

  async function tickFolder(name: string) {
    await userEvent.click(screen.getByRole("checkbox", { name: `Select folder ${name}` }));
  }

  async function openDelete(noun = "folders") {
    await userEvent.click(screen.getByRole("button", { name: `Delete selected ${noun}` }));
  }

  it("gives every folder row a checkbox that opens the bulk bar, without Export or Merge", async () => {
    seedFolders();
    setup();
    await flushAsyncEffects();
    expect(screen.queryByRole("region", { name: "Recipe bulk actions" })).not.toBeInTheDocument();

    await tickFolder("Baking");
    expect(screen.getByRole("region", { name: "Recipe bulk actions" })).toBeInTheDocument();
    expect(screen.getByText("1 folder selected")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Export selected recipes" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Merge selected recipes" })).toBeNull();
  });

  const checkbox = (name: string) => screen.getByRole("checkbox", { name });
  const selectAllChildren = () => screen.queryByRole("button", { name: "Select all children" });

  async function clickSelectAllChildren() {
    await userEvent.click(screen.getByRole("button", { name: "Select all children" }));
  }

  it("selects every subfolder and recipe below a ticked folder", async () => {
    seedFolders();
    setup();
    await flushAsyncEffects();

    await tickFolder("Pantry");
    await clickSelectAllChildren();

    expect(checkbox("Select folder Baking")).toBeChecked();
    expect(checkbox("Select folder Soups")).toBeChecked();
    for (const title of ["Cake", "Bread", "Stew"]) {
      expect(checkbox(`Select recipe ${title}`)).toBeChecked();
    }
    expect(checkbox("Select folder Dinner")).not.toBeChecked();
    expect(screen.getByText("3 selected")).toBeInTheDocument();
    expect(screen.getByText("3 folders selected")).toBeInTheDocument();
    // Nothing is left to add, so the button goes away.
    expect(selectAllChildren()).not.toBeInTheDocument();
  });

  it("selects the children of all ticked folders, keeping what was already ticked", async () => {
    seedFolders();
    createRecipe(bookDoc, { title: "Loose", description: "v1" });
    setup();
    await flushAsyncEffects();

    await userEvent.click(checkbox("Select recipe Loose"));
    await tickFolder("Baking");
    await tickFolder("Soups");
    await clickSelectAllChildren();

    for (const title of ["Cake", "Bread", "Stew", "Loose"]) {
      expect(checkbox(`Select recipe ${title}`)).toBeChecked();
    }
    expect(checkbox("Select folder Pantry")).not.toBeChecked();
    expect(screen.getByText("4 selected")).toBeInTheDocument();
    expect(screen.getByText("2 folders selected")).toBeInTheDocument();
  });

  it("selects children hidden inside a collapsed folder", async () => {
    seedFolders();
    setup();
    await flushAsyncEffects();

    await userEvent.click(screen.getByRole("button", { name: "Collapse folder Pantry" }));
    await tickFolder("Pantry");
    await clickSelectAllChildren();

    expect(screen.getByText("3 selected")).toBeInTheDocument();
    expect(screen.getByText("3 folders selected")).toBeInTheDocument();
  });

  it("offers no select all children without a ticked folder that holds something", async () => {
    seedFolders();
    setup();
    await flushAsyncEffects();

    await userEvent.click(checkbox("Select recipe Cake"));
    expect(selectAllChildren()).not.toBeInTheDocument();
    await tickFolder("Dinner");
    expect(selectAllChildren()).not.toBeInTheDocument();
  });

  it("deletes a folder and all its selected children together", async () => {
    seedFolders();
    setup();
    await flushAsyncEffects();

    await tickFolder("Pantry");
    await clickSelectAllChildren();
    await openDelete("recipes and folders");
    const dialog = screen.getByRole("dialog");
    expect(within(dialog).getByText("Delete 3 recipes and 3 folders?")).toBeInTheDocument();
    expect(
      within(dialog).getByText(
        "Everything inside these folders is also selected, so it will be deleted.",
      ),
    ).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Confirm delete" }));

    expect(folderNames()).toEqual(["Dinner"]);
    expect(getRecipes(bookDoc)).toEqual([]);
  });

  it("moves what is inside to the folder's own parent by default", async () => {
    const { pantry } = seedFolders();
    setup();
    await flushAsyncEffects();

    await tickFolder("Baking");
    await openDelete();
    const dialog = screen.getByRole("dialog", { name: "Confirm delete folders" });
    expect(within(dialog).getByText("Delete 1 folder?")).toBeInTheDocument();
    expect(
      within(dialog).getByRole("radio", { name: /Move 0 subfolders and 2 recipes to/ }),
    ).toBeChecked();
    await userEvent.click(screen.getByRole("button", { name: "Confirm delete" }));

    expect(folderNames()).toEqual(["Dinner", "Pantry", "Soups"]);
    expect(recipeParent("Cake")).toBe(pantry.id);
    expect(recipeParent("Bread")).toBe(pantry.id);
    expect(screen.queryByRole("checkbox", { name: "Select folder Baking" })).toBeNull();
    // The recipes are still on the page, now under Pantry.
    expect(screen.getByRole("checkbox", { name: "Select recipe Cake" })).toBeInTheDocument();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("moves subfolders too when a folder that holds folders is deleted", async () => {
    const { baking, soups } = seedFolders();
    setup();
    await flushAsyncEffects();

    await tickFolder("Pantry");
    await openDelete();
    await userEvent.click(screen.getByRole("button", { name: "Confirm delete" }));

    expect(folderNames()).toEqual(["Baking", "Dinner", "Soups"]);
    const parents = Object.fromEntries(
      getRecipeFoldersFlat(bookDoc).map((f) => [f.id, f.parent_folder_id]),
    );
    expect(parents[baking.id]).toBeUndefined();
    expect(parents[soups.id]).toBeUndefined();
  });

  it("can move what is inside to the top level", async () => {
    seedFolders();
    setup();
    await flushAsyncEffects();

    await tickFolder("Baking");
    await openDelete();
    await userEvent.selectOptions(
      screen.getByRole("combobox", { name: "Move what is inside to" }),
      "root",
    );
    await userEvent.click(screen.getByRole("button", { name: "Confirm delete" }));

    expect(recipeParent("Cake")).toBeUndefined();
  });

  it("can move what is inside to another folder, but never one being deleted", async () => {
    const { dinner } = seedFolders();
    setup();
    await flushAsyncEffects();

    await tickFolder("Pantry");
    await tickFolder("Soups");
    await openDelete();
    const select = screen.getByRole("combobox", { name: "Move what is inside to" });
    const values = within(select)
      .getAllByRole("option")
      .map((o) => o.getAttribute("value"));
    // Pantry (and so Baking and Soups) is being deleted; only Dinner is left to choose.
    expect(values).toEqual(["parent", "root", `folder:${dinner.id}`]);

    await userEvent.selectOptions(select, `folder:${dinner.id}`);
    await userEvent.click(screen.getByRole("button", { name: "Confirm delete" }));

    // Stew sat in a deleted folder, so it moved to Dinner. Baking sat directly in a deleted
    // folder, so it moved to Dinner with Cake still inside it.
    expect(folderNames()).toEqual(["Baking", "Dinner"]);
    expect(recipeParent("Stew")).toBe(dinner.id);
    const baking = getRecipeFoldersFlat(bookDoc).find((f) => f.name === "Baking");
    expect(baking?.parent_folder_id).toBe(dinner.id);
    expect(recipeParent("Cake")).toBe(baking?.id);
  });

  it("can delete everything inside, listing the recipes that go", async () => {
    seedFolders();
    setup();
    await flushAsyncEffects();

    await tickFolder("Pantry");
    await openDelete();
    await userEvent.click(screen.getByRole("radio", { name: "Delete everything inside" }));
    const dialog = screen.getByRole("dialog");
    expect(
      within(dialog).getByText(/2 subfolders and 3 recipes will be deleted:/),
    ).toBeInTheDocument();
    for (const title of ["Cake", "Bread", "Stew"]) {
      expect(within(dialog).getByText(title)).toBeInTheDocument();
    }
    await userEvent.click(screen.getByRole("button", { name: "Confirm delete" }));

    expect(folderNames()).toEqual(["Dinner"]);
    expect(getRecipes(bookDoc)).toEqual([]);
  });

  it("needs no choice for an empty folder", async () => {
    seedFolders();
    setup();
    await flushAsyncEffects();

    await tickFolder("Dinner");
    await openDelete();
    expect(screen.getByText("This folder is empty.")).toBeInTheDocument();
    expect(screen.queryByRole("radio")).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Confirm delete" }));
    expect(folderNames()).toEqual(["Baking", "Pantry", "Soups"]);
  });

  it("changes nothing when cancelled, and forgets the choice for next time", async () => {
    seedFolders();
    setup();
    await flushAsyncEffects();

    await tickFolder("Baking");
    await openDelete();
    await userEvent.click(screen.getByRole("radio", { name: "Delete everything inside" }));
    await userEvent.click(screen.getByRole("button", { name: "Cancel delete" }));

    expect(folderNames()).toEqual(["Baking", "Dinner", "Pantry", "Soups"]);
    expect(getRecipes(bookDoc)).toHaveLength(3);
    await openDelete();
    expect(screen.getByRole("radio", { name: /Move 0 subfolders/ })).toBeChecked();
  });

  it("deletes ticked recipes, versions and folders together, and says so", async () => {
    const { pantry } = seedFolders();
    createRecipeWithVersions("Pie", ["Draft", "Final"]);
    setup();
    await flushAsyncEffects();

    await userEvent.click(screen.getByRole("checkbox", { name: "Select recipe Cake" }));
    await userEvent.click(screen.getByRole("checkbox", { name: "Select version Draft of Pie" }));
    await tickFolder("Baking");
    expect(screen.getByText("1 selected")).toBeInTheDocument();
    expect(screen.getByText("1 version selected")).toBeInTheDocument();
    expect(screen.getByText("1 folder selected")).toBeInTheDocument();

    await openDelete("recipes, versions and folders");
    expect(screen.getByText("Delete 1 recipe, 1 version and 1 folder?")).toBeInTheDocument();
    // Cake is deleted on its own, so only Bread is left to move.
    expect(screen.getByRole("radio", { name: /Move 0 subfolders and 1 recipe to/ })).toBeChecked();
    await userEvent.click(screen.getByRole("button", { name: "Confirm delete" }));

    expect(
      getRecipes(bookDoc)
        .map((r) => r.title)
        .sort(),
    ).toEqual(["Bread", "Pie", "Stew"]);
    expect(recipeParent("Bread")).toBe(pantry.id);
    expect(versionDescriptions("Pie")).toEqual(["Final"]);
    expect(folderNames()).toEqual(["Dinner", "Pantry", "Soups"]);
  });

  it("does not list a recipe being deleted on its own among those the folder deletes", async () => {
    seedFolders();
    setup();
    await flushAsyncEffects();

    await userEvent.click(screen.getByRole("checkbox", { name: "Select recipe Cake" }));
    await tickFolder("Baking");
    await openDelete("recipes and folders");
    await userEvent.click(screen.getByRole("radio", { name: "Delete everything inside" }));
    const dialog = screen.getByRole("dialog");
    expect(within(dialog).getByText("Bread")).toBeInTheDocument();
    expect(within(dialog).queryByText("Cake")).not.toBeInTheDocument();
  });

  it("clearing the selection clears ticked folders too", async () => {
    seedFolders();
    setup();
    await flushAsyncEffects();
    await tickFolder("Baking");
    await userEvent.click(screen.getByRole("button", { name: "Clear" }));
    expect(screen.queryByRole("region", { name: "Recipe bulk actions" })).not.toBeInTheDocument();
    expect(screen.getByRole("checkbox", { name: "Select folder Baking" })).not.toBeChecked();
  });

  it("deletes several folders at once", async () => {
    seedFolders();
    setup();
    await flushAsyncEffects();
    await tickFolder("Soups");
    await tickFolder("Dinner");
    expect(screen.getByText("2 folders selected")).toBeInTheDocument();
    await openDelete();
    expect(screen.getByText("Delete 2 folders?")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Confirm delete" }));
    expect(folderNames()).toEqual(["Baking", "Pantry"]);
  });
});

describe("BulkRecipeEditorPage — merge", () => {
  it("Merge button appears only when 2+ recipes are selected", async () => {
    createRecipe(bookDoc, { title: "A", description: DEFAULT_VERSION_DESCRIPTION });
    createRecipe(bookDoc, { title: "B", description: DEFAULT_VERSION_DESCRIPTION });
    setup();
    await userEvent.click(screen.getByRole("checkbox", { name: "Select recipe A" }));
    expect(
      screen.queryByRole("button", { name: "Merge selected recipes" }),
    ).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("checkbox", { name: "Select recipe B" }));
    expect(screen.getByRole("button", { name: "Merge selected recipes" })).toBeInTheDocument();
  });

  it("clicking Merge shows the merge name input", async () => {
    createRecipe(bookDoc, { title: "A", description: DEFAULT_VERSION_DESCRIPTION });
    createRecipe(bookDoc, { title: "B", description: DEFAULT_VERSION_DESCRIPTION });
    setup();
    await userEvent.click(screen.getByRole("checkbox", { name: "Select recipe A" }));
    await userEvent.click(screen.getByRole("checkbox", { name: "Select recipe B" }));
    await userEvent.click(screen.getByRole("button", { name: "Merge selected recipes" }));
    expect(screen.getByRole("textbox", { name: "Merged recipe name" })).toBeInTheDocument();
  });

  it("submitting merge with a name creates merged recipe and removes originals", async () => {
    createRecipe(bookDoc, { title: "A", description: DEFAULT_VERSION_DESCRIPTION });
    createRecipe(bookDoc, { title: "B", description: DEFAULT_VERSION_DESCRIPTION });
    setup();
    await userEvent.click(screen.getByRole("checkbox", { name: "Select recipe A" }));
    await userEvent.click(screen.getByRole("checkbox", { name: "Select recipe B" }));
    await userEvent.click(screen.getByRole("button", { name: "Merge selected recipes" }));
    await userEvent.type(screen.getByRole("textbox", { name: "Merged recipe name" }), "A+B");
    await userEvent.click(screen.getByRole("button", { name: "Confirm merge" }));
    expect(screen.queryByText("A")).not.toBeInTheDocument();
    expect(screen.queryByText("B")).not.toBeInTheDocument();
    expect(screen.getByText("A+B")).toBeInTheDocument();
  });

  it("Confirm merge is disabled when name is empty", async () => {
    createRecipe(bookDoc, { title: "A", description: DEFAULT_VERSION_DESCRIPTION });
    createRecipe(bookDoc, { title: "B", description: DEFAULT_VERSION_DESCRIPTION });
    setup();
    await userEvent.click(screen.getByRole("checkbox", { name: "Select recipe A" }));
    await userEvent.click(screen.getByRole("checkbox", { name: "Select recipe B" }));
    await userEvent.click(screen.getByRole("button", { name: "Merge selected recipes" }));
    expect(screen.getByRole("button", { name: "Confirm merge" })).toBeDisabled();
  });

  it("Cancel merge hides the form", async () => {
    createRecipe(bookDoc, { title: "A", description: DEFAULT_VERSION_DESCRIPTION });
    createRecipe(bookDoc, { title: "B", description: DEFAULT_VERSION_DESCRIPTION });
    setup();
    await userEvent.click(screen.getByRole("checkbox", { name: "Select recipe A" }));
    await userEvent.click(screen.getByRole("checkbox", { name: "Select recipe B" }));
    await userEvent.click(screen.getByRole("button", { name: "Merge selected recipes" }));
    await userEvent.click(screen.getByRole("button", { name: "Cancel merge" }));
    expect(screen.queryByRole("textbox", { name: "Merged recipe name" })).not.toBeInTheDocument();
  });

  it("shows an error alert and keeps the form open when merge throws", async () => {
    const a = createRecipe(bookDoc, { title: "A", description: DEFAULT_VERSION_DESCRIPTION });
    createRecipe(bookDoc, { title: "B", description: DEFAULT_VERSION_DESCRIPTION });
    setup();
    await userEvent.click(screen.getByRole("checkbox", { name: "Select recipe A" }));
    await userEvent.click(screen.getByRole("checkbox", { name: "Select recipe B" }));
    await userEvent.click(screen.getByRole("button", { name: "Merge selected recipes" }));
    await userEvent.type(screen.getByRole("textbox", { name: "Merged recipe name" }), "A+B");

    // Delete recipe A externally so merge() will throw "Recipe not found".
    // Wrap in act() because the external mutation fires the store observer's setState.
    act(() => deleteRecipe(bookDoc, a.id));

    await userEvent.click(screen.getByRole("button", { name: "Confirm merge" }));

    // Error alert must appear and the form must stay open
    expect(screen.getByRole("alert")).toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: "Merged recipe name" })).toBeInTheDocument();
  });
});

describe("BulkRecipeEditorPage — virtual root folder", () => {
  it("shows the virtual Recipes folder row", async () => {
    setup();
    await flushAsyncEffects();
    expect(screen.getByRole("button", { name: "Collapse Recipes folder" })).toBeInTheDocument();
    // "Recipes" appears in both the h1 heading and the virtual root folder cell
    expect(screen.getAllByText("Recipes").length).toBeGreaterThanOrEqual(2);
  });

  it("Recipes folder is expanded by default", async () => {
    createRecipe(bookDoc, { title: "Stew", description: DEFAULT_VERSION_DESCRIPTION });
    setup();
    await flushAsyncEffects();
    expect(screen.getByRole("button", { name: "Collapse Recipes folder" })).toBeInTheDocument();
    expect(screen.getByText("Stew")).toBeInTheDocument();
  });

  it("collapsing root hides all recipes", async () => {
    createRecipe(bookDoc, { title: "Stew", description: DEFAULT_VERSION_DESCRIPTION });
    setup();
    await userEvent.click(screen.getByRole("button", { name: "Collapse Recipes folder" }));
    expect(screen.queryByText("Stew")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Expand Recipes folder" })).toBeInTheDocument();
  });

  it("collapsing then expanding root shows recipes again", async () => {
    createRecipe(bookDoc, { title: "Stew", description: DEFAULT_VERSION_DESCRIPTION });
    setup();
    await userEvent.click(screen.getByRole("button", { name: "Collapse Recipes folder" }));
    await userEvent.click(screen.getByRole("button", { name: "Expand Recipes folder" }));
    expect(screen.getByText("Stew")).toBeInTheDocument();
  });

  it("shows empty message inside table when no recipes exist", async () => {
    setup();
    await flushAsyncEffects();
    expect(screen.getByText(/No recipes yet/i)).toBeInTheDocument();
    expect(screen.getByRole("table", { name: "Recipe list" })).toBeInTheDocument();
  });
});

// ---------------------------------------------------------------------------
// Persisted view state
// ---------------------------------------------------------------------------

describe("BulkRecipeEditorPage — persisted expand/collapse state", () => {
  it("restores a collapsed folder after a reload", async () => {
    const folder = createRecipeFolder(bookDoc, "Soups");
    createRecipe(bookDoc, {
      title: "Tomato Soup",
      parent_folder_id: folder.id,
      description: DEFAULT_VERSION_DESCRIPTION,
    });
    const { unmount } = setup();
    await userEvent.click(screen.getByRole("button", { name: "Collapse folder Soups" }));
    unmount();

    setup();
    await flushAsyncEffects();
    expect(screen.getByRole("button", { name: "Expand folder Soups" })).toBeInTheDocument();
    expect(screen.queryByText("Tomato Soup")).not.toBeInTheDocument();
  });

  it("restores a collapsed recipe's versions after a reload", async () => {
    createRecipe(bookDoc, { title: "Pie", description: DEFAULT_VERSION_DESCRIPTION });
    const { unmount } = setup();
    await userEvent.click(screen.getByRole("button", { name: "Collapse versions of Pie" }));
    unmount();

    setup();
    await flushAsyncEffects();
    expect(screen.getByRole("button", { name: "Expand versions of Pie" })).toBeInTheDocument();
    expect(screen.queryByText(DEFAULT_VERSION_DESCRIPTION)).not.toBeInTheDocument();
  });

  it("restores the collapsed root folder after a reload", async () => {
    createRecipe(bookDoc, { title: "Stew", description: DEFAULT_VERSION_DESCRIPTION });
    const { unmount } = setup();
    await userEvent.click(screen.getByRole("button", { name: "Collapse Recipes folder" }));
    unmount();

    setup();
    await flushAsyncEffects();
    expect(screen.getByRole("button", { name: "Expand Recipes folder" })).toBeInTheDocument();
    expect(screen.queryByText("Stew")).not.toBeInTheDocument();
  });

  it("falls back to fully expanded when the stored view state is unreadable", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    localStorage.setItem(BULK_RECIPE_VIEW_KEY, '{"root_collapsed":"nope"}');
    const folder = createRecipeFolder(bookDoc, "Soups");
    createRecipe(bookDoc, {
      title: "Tomato Soup",
      parent_folder_id: folder.id,
      description: DEFAULT_VERSION_DESCRIPTION,
    });
    setup();
    await flushAsyncEffects();
    expect(screen.getByText("Tomato Soup")).toBeInTheDocument();
    expect(warn).toHaveBeenCalledWith(expect.stringContaining(BULK_RECIPE_VIEW_KEY));
    warn.mockRestore();
  });
});

describe("BulkRecipeEditorPage — New menu on root folder", () => {
  it("root folder row has a New Recipe default button and a chevron menu", async () => {
    setup();
    await flushAsyncEffects();
    expect(screen.getByRole("button", { name: "New recipe in Recipes" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "New item in Recipes" })).toBeInTheDocument();
  });

  it("the default New Recipe button navigates to /recipes/new", async () => {
    setup();
    await userEvent.click(screen.getByRole("button", { name: "New recipe in Recipes" }));
    expect(mockNavigate).toHaveBeenCalledWith("/recipes/new");
  });

  it("clicking the chevron opens a menu with New Folder option", async () => {
    setup();
    await userEvent.click(screen.getByRole("button", { name: "New item in Recipes" }));
    expect(await screen.findByRole("menuitem", { name: "📂 Folder" })).toBeInTheDocument();
  });

  it("New Folder menu item shows inline folder name form", async () => {
    setup();
    await userEvent.click(screen.getByRole("button", { name: "New item in Recipes" }));
    await userEvent.click(await screen.findByRole("menuitem", { name: "📂 Folder" }));
    expect(screen.getByRole("textbox", { name: "New folder name" })).toBeInTheDocument();
  });

  it("submitting the new root folder creates the folder", async () => {
    setup();
    await userEvent.click(screen.getByRole("button", { name: "New item in Recipes" }));
    await userEvent.click(await screen.findByRole("menuitem", { name: "📂 Folder" }));
    await userEvent.type(screen.getByRole("textbox", { name: "New folder name" }), "Desserts");
    await userEvent.click(screen.getByRole("button", { name: "Confirm new folder" }));
    expect(screen.getByText("Desserts")).toBeInTheDocument();
    expect(screen.queryByRole("textbox", { name: "New folder name" })).not.toBeInTheDocument();
  });

  it("cancelling the new root folder hides the form", async () => {
    setup();
    await userEvent.click(screen.getByRole("button", { name: "New item in Recipes" }));
    await userEvent.click(await screen.findByRole("menuitem", { name: "📂 Folder" }));
    await userEvent.click(screen.getByRole("button", { name: "Cancel new folder" }));
    expect(screen.queryByRole("textbox", { name: "New folder name" })).not.toBeInTheDocument();
  });

  it("Escape closes the chevron menu", async () => {
    setup();
    await userEvent.click(screen.getByRole("button", { name: "New item in Recipes" }));
    expect(await screen.findByRole("menuitem", { name: "📂 Folder" })).toBeInTheDocument();
    await userEvent.keyboard("{Escape}");
    await waitFor(() =>
      expect(screen.queryByRole("menuitem", { name: "📂 Folder" })).not.toBeInTheDocument(),
    );
  });
});

describe("BulkRecipeEditorPage — New menu on folder rows", () => {
  it("folder rows have a New Recipe default button and a chevron menu", async () => {
    createRecipeFolder(bookDoc, "Mains");
    setup();
    await flushAsyncEffects();
    expect(screen.getByRole("button", { name: "New recipe in folder Mains" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "New item in folder Mains" })).toBeInTheDocument();
  });

  it("the default New Recipe button navigates with parentFolderId state", async () => {
    const folder = createRecipeFolder(bookDoc, "Mains");
    setup();
    await userEvent.click(screen.getByRole("button", { name: "New recipe in folder Mains" }));
    expect(mockNavigate).toHaveBeenCalledWith("/recipes/new", {
      state: { parentFolderId: folder.id },
    });
  });

  it("New Folder menu item shows inline folder name form", async () => {
    createRecipeFolder(bookDoc, "Mains");
    setup();
    await userEvent.click(screen.getByRole("button", { name: "New item in folder Mains" }));
    await userEvent.click(await screen.findByRole("menuitem", { name: "📂 Folder" }));
    expect(screen.getByRole("textbox", { name: "New folder name" })).toBeInTheDocument();
  });

  it("cancelling the new sub-folder form hides the form", async () => {
    createRecipeFolder(bookDoc, "Mains");
    setup();
    await userEvent.click(screen.getByRole("button", { name: "New item in folder Mains" }));
    await userEvent.click(await screen.findByRole("menuitem", { name: "📂 Folder" }));
    await userEvent.click(screen.getByRole("button", { name: "Cancel new folder" }));
    expect(screen.queryByRole("textbox", { name: "New folder name" })).not.toBeInTheDocument();
  });

  it("submitting the new sub-folder creates it and hides the form", async () => {
    createRecipeFolder(bookDoc, "Mains");
    setup();
    // Mains starts expanded, so the new child folder is visible after creation.
    await userEvent.click(screen.getByRole("button", { name: "New item in folder Mains" }));
    await userEvent.click(await screen.findByRole("menuitem", { name: "📂 Folder" }));
    await userEvent.type(screen.getByRole("textbox", { name: "New folder name" }), "Pasta");
    await userEvent.click(screen.getByRole("button", { name: "Confirm new folder" }));
    expect(screen.getByText("Pasta")).toBeInTheDocument();
    expect(screen.queryByRole("textbox", { name: "New folder name" })).not.toBeInTheDocument();
  });
});

describe("BulkRecipeEditorPage — inline folder rename", () => {
  it("double-clicking a folder name shows the rename input pre-filled with the current name", async () => {
    createRecipeFolder(bookDoc, "Mains");
    setup();
    await userEvent.dblClick(screen.getByText("Mains"));
    const input = screen.getByRole("textbox", { name: "Rename folder Mains" });
    expect(input).toBeInTheDocument();
    expect(input).toHaveValue("Mains");
  });

  it("changing the name and confirming updates the folder", async () => {
    createRecipeFolder(bookDoc, "Mains");
    setup();
    await userEvent.dblClick(screen.getByText("Mains"));
    const input = screen.getByRole("textbox", { name: "Rename folder Mains" });
    await userEvent.clear(input);
    await userEvent.type(input, "Dinners");
    await userEvent.click(screen.getByRole("button", { name: "Confirm rename folder" }));
    expect(screen.queryByRole("textbox", { name: "Rename folder Mains" })).not.toBeInTheDocument();
    expect(screen.getByText("Dinners")).toBeInTheDocument();
  });

  it("pressing Escape cancels the rename and restores the original name", async () => {
    createRecipeFolder(bookDoc, "Mains");
    setup();
    await userEvent.dblClick(screen.getByText("Mains"));
    await userEvent.keyboard("{Escape}");
    expect(screen.queryByRole("textbox", { name: "Rename folder Mains" })).not.toBeInTheDocument();
    expect(screen.getByText("Mains")).toBeInTheDocument();
  });

  it("clicking the cancel button hides the rename form", async () => {
    createRecipeFolder(bookDoc, "Mains");
    setup();
    await userEvent.dblClick(screen.getByText("Mains"));
    await userEvent.click(screen.getByRole("button", { name: "Cancel rename folder" }));
    expect(screen.queryByRole("textbox", { name: "Rename folder Mains" })).not.toBeInTheDocument();
    expect(screen.getByText("Mains")).toBeInTheDocument();
  });

  it("confirm button is disabled when the name is empty", async () => {
    createRecipeFolder(bookDoc, "Mains");
    setup();
    await userEvent.dblClick(screen.getByText("Mains"));
    await userEvent.clear(screen.getByRole("textbox", { name: "Rename folder Mains" }));
    expect(screen.getByRole("button", { name: "Confirm rename folder" })).toBeDisabled();
  });

  it("pressing Enter on the folder name span starts the rename", async () => {
    createRecipeFolder(bookDoc, "Mains");
    setup();
    screen.getByText("Mains").focus();
    await userEvent.keyboard("{Enter}");
    expect(screen.getByRole("textbox", { name: "Rename folder Mains" })).toBeInTheDocument();
  });

  it("clicking outside the rename form cancels it", async () => {
    createRecipeFolder(bookDoc, "Mains");
    setup();
    await userEvent.dblClick(screen.getByText("Mains"));
    await userEvent.click(screen.getByRole("heading", { name: "Recipes" }));
    expect(screen.queryByRole("textbox", { name: "Rename folder Mains" })).not.toBeInTheDocument();
  });

  it("Escape returns focus to the folder name span", async () => {
    createRecipeFolder(bookDoc, "Mains");
    setup();
    await userEvent.dblClick(screen.getByText("Mains"));
    await userEvent.keyboard("{Escape}");
    expect(screen.getByText("Mains")).toHaveFocus();
  });

  it("after submitting a rename focus returns to the updated folder name span", async () => {
    createRecipeFolder(bookDoc, "Mains");
    setup();
    await userEvent.dblClick(screen.getByText("Mains"));
    await userEvent.clear(screen.getByRole("textbox", { name: "Rename folder Mains" }));
    await userEvent.type(screen.getByRole("textbox", { name: "Rename folder Mains" }), "Dinners");
    await userEvent.keyboard("{Enter}");
    expect(screen.getByText("Dinners")).toHaveFocus();
  });
});

describe("BulkRecipeEditorPage — edit navigation", () => {
  it("Edit keeps the recipe in the list after navigating away", async () => {
    const recipe = createRecipe(bookDoc, { title: "Lasagne" });
    const latestVersionId = recipe.versions.at(-1)?.id;
    setup();
    await userEvent.click(screen.getByRole("button", { name: "More actions for recipe Lasagne" }));
    await userEvent.click(await screen.findByRole("menuitem", { name: "🖊️ Edit" }));
    expect(mockNavigate).toHaveBeenCalledWith(`/recipes/${recipe.id}/v/${latestVersionId}`);
    // Recipe must still be visible — Edit does not delete or clear it
    expect(screen.getByText("Lasagne")).toBeInTheDocument();
  });

  it("Edit a specific version navigates to that version and keeps recipe in list", async () => {
    const recipe = createRecipe(bookDoc, { title: "Risotto" });
    const version = recipe.versions[0];
    setup();
    await userEvent.click(
      screen.getByRole("button", {
        name: `More actions for version ${version?.description || "Untitled version"}`,
      }),
    );
    await userEvent.click(await screen.findByRole("menuitem", { name: "🖊️ Edit" }));
    expect(mockNavigate).toHaveBeenCalledWith(`/recipes/${recipe.id}/v/${version?.id}`);
    // Recipe row must still be present — version edit does not mutate the list
    expect(screen.getByText("Risotto")).toBeInTheDocument();
  });
});

// ---------------------------------------------------------------------------
// Start session
// ---------------------------------------------------------------------------

describe("BulkRecipeEditorPage — start session", () => {
  it("recipe row Start creates a session for the latest version and navigates to it", async () => {
    const recipe = createRecipe(bookDoc, { title: "Risotto" });
    setup();
    await flushAsyncEffects();

    await userEvent.click(screen.getByRole("button", { name: "Start session for Risotto" }));

    const sessions = getSessions(bookDoc);
    expect(sessions).toHaveLength(1);
    expect(sessions[0]?.recipe_id).toBe(recipe.id);
    expect(sessions[0]?.recipe_version_id).toBe(recipe.versions.at(-1)?.id);
    expect(mockNavigate).toHaveBeenCalledWith(`/sessions/${sessions[0]?.id}`);
  });

  it("version row Start creates a session for that specific version", async () => {
    const recipe = createRecipe(bookDoc, { title: "Risotto" });
    const version = recipe.versions[0];
    setup();
    await flushAsyncEffects();

    await userEvent.click(
      screen.getByRole("button", {
        name: `Start session for version ${version?.description || "Untitled version"}`,
      }),
    );

    const sessions = getSessions(bookDoc);
    expect(sessions).toHaveLength(1);
    expect(sessions[0]?.recipe_version_id).toBe(version?.id);
    expect(mockNavigate).toHaveBeenCalledWith(`/sessions/${sessions[0]?.id}`);
  });
});

describe("BulkRecipeEditorPage — export", () => {
  beforeEach(() => {
    mockDownload.mockClear();
  });

  async function select(title: string) {
    await userEvent.click(screen.getByRole("checkbox", { name: `Select recipe ${title}` }));
  }

  it("offers to export only once a recipe is selected", async () => {
    createRecipe(bookDoc, { title: "Tacos" });
    setup();
    await flushAsyncEffects();
    expect(
      screen.queryByRole("button", { name: "Export selected recipes" }),
    ).not.toBeInTheDocument();

    await select("Tacos");
    expect(screen.getByRole("button", { name: "Export selected recipes" })).toBeInTheDocument();
  });

  it("downloads the selected recipes only, as a file named for what it holds", async () => {
    createRecipe(bookDoc, { title: "Tacos" });
    createRecipe(bookDoc, { title: "Pie" });
    setup();
    await flushAsyncEffects();
    await select("Tacos");
    await userEvent.click(screen.getByRole("button", { name: "Export selected recipes" }));

    const { filename, book } = downloaded();
    expect(filename).toMatch(/^recipe-book-recipes-\d{4}-\d{2}-\d{2}\.json$/);
    expect(book.recipes.map((r) => r.title)).toEqual(["Tacos"]);
    expect(book.recipes[0]?.versions).toHaveLength(1);
  });

  it("downloads every selected recipe", async () => {
    createRecipe(bookDoc, { title: "Tacos" });
    createRecipe(bookDoc, { title: "Pie" });
    setup();
    await flushAsyncEffects();
    await userEvent.click(screen.getByRole("checkbox", { name: "Select all recipes" }));
    await userEvent.click(screen.getByRole("button", { name: "Export selected recipes" }));

    expect(downloaded().book.recipes.map((r) => r.title)).toEqual(["Pie", "Tacos"]);
  });

  it("brings the folder a recipe sits in", async () => {
    const folder = createRecipeFolder(bookDoc, "Dinner");
    createRecipe(bookDoc, { title: "Tacos", parent_folder_id: folder.id });
    setup();
    await flushAsyncEffects();
    await select("Tacos");
    await userEvent.click(screen.getByRole("button", { name: "Export selected recipes" }));

    expect(downloaded().book.recipe_folders.map((f) => f.name)).toEqual(["Dinner"]);
  });

  it("says what was exported, until dismissed", async () => {
    createRecipe(bookDoc, { title: "Tacos" });
    setup();
    await flushAsyncEffects();
    await select("Tacos");
    await userEvent.click(screen.getByRole("button", { name: "Export selected recipes" }));
    expect(screen.getByRole("status")).toHaveTextContent("Exported 1 recipe with 0 ingredients.");

    await userEvent.click(screen.getByRole("button", { name: "Dismiss" }));
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
  });

  it("keeps the selection after exporting, since exporting changes nothing", async () => {
    createRecipe(bookDoc, { title: "Tacos" });
    setup();
    await flushAsyncEffects();
    await select("Tacos");
    await userEvent.click(screen.getByRole("button", { name: "Export selected recipes" }));
    expect(screen.getByRole("checkbox", { name: "Select recipe Tacos" })).toBeChecked();
  });
});

describe("BulkRecipeEditorPage — import", () => {
  it("puts '↳ Import' to the left of '➕ Recipe' in the header", async () => {
    setup();
    await flushAsyncEffects();
    const importButton = screen.getByRole("button", { name: "Import recipes" });
    const newButton = screen.getByRole("button", { name: "New Recipe" });
    expect(importButton).toHaveTextContent("↳ Import");
    expect(
      importButton.compareDocumentPosition(newButton) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it("shows a ☰ on a recipe row's menu, and keeps ▾ on the folder menus", async () => {
    createRecipe(bookDoc, { title: "Soup", description: DEFAULT_VERSION_DESCRIPTION });
    setup();
    await flushAsyncEffects();
    expect(screen.getByRole("button", { name: "More actions for recipe Soup" })).toHaveTextContent(
      "☰",
    );
    expect(screen.getByRole("button", { name: "New item in Recipes" })).toHaveTextContent("▾");
  });

  it("opens the import dialog for recipes, and closes it again", async () => {
    setup();
    await flushAsyncEffects();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: "Import recipes" }));
    expect(screen.getByRole("dialog", { name: "Import recipes" })).toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("shows an imported recipe in the list once the import is done", async () => {
    const source = new Y.Doc();
    createRecipe(source, { title: "Imported Pie", description: "v1" });
    const file = new File(
      [
        serializeRecipeBookExport(
          exportRecipes(
            source,
            getRecipes(source).map((r) => r.id),
          ),
        ),
      ],
      "pie.json",
      { type: "application/json" },
    );
    setup();
    await flushAsyncEffects();
    await userEvent.click(screen.getByRole("button", { name: "Import recipes" }));
    await userEvent.upload(screen.getByLabelText("Export file"), file);
    await screen.findByLabelText("Destination folder");
    await userEvent.click(screen.getByRole("button", { name: "Next" }));
    await userEvent.click(screen.getByRole("button", { name: "Import" }));
    await userEvent.click(screen.getByRole("button", { name: "Close" }));

    expect(await screen.findByText("Imported Pie")).toBeInTheDocument();
  });
});

describe("BulkRecipeEditorPage — move", () => {
  function seed() {
    const dinner = createRecipeFolder(bookDoc, "Dinner");
    const soups = createRecipeFolder(bookDoc, "Soups", dinner.id);
    const stew = createRecipe(bookDoc, {
      title: "Stew",
      description: DEFAULT_VERSION_DESCRIPTION,
      parent_folder_id: soups.id,
    });
    return { dinner, soups, stew };
  }

  const checkbox = (name: string) => screen.getByRole("checkbox", { name });
  const folderParent = (name: string) =>
    getRecipeFoldersFlat(bookDoc).find((f) => f.name === name)?.parent_folder_id;
  const stewFolder = () => getRecipes(bookDoc)[0]?.parent_folder_id;

  it("offers Move for recipes and folders, not for versions alone", async () => {
    seed();
    setup();
    await flushAsyncEffects();
    await userEvent.click(checkbox(`Select version ${DEFAULT_VERSION_DESCRIPTION} of Stew`));
    expect(screen.queryByRole("button", { name: /^Move selected/ })).toBeNull();
    await userEvent.click(checkbox("Select recipe Stew"));
    expect(screen.getByRole("button", { name: "Move selected recipes" })).toBeInTheDocument();
    await userEvent.click(checkbox("Select folder Soups"));
    expect(
      screen.getByRole("button", { name: "Move selected recipes and folders" }),
    ).toBeInTheDocument();
  });

  it("moves a recipe to the top level and clears the selection", async () => {
    seed();
    setup();
    await flushAsyncEffects();
    await userEvent.click(checkbox("Select recipe Stew"));
    await userEvent.click(screen.getByRole("button", { name: "Move selected recipes" }));
    await userEvent.click(screen.getByRole("button", { name: "Confirm move" }));
    expect(stewFolder()).toBeUndefined();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.queryByRole("region", { name: "Recipe bulk actions" })).toBeNull();
  });

  it("moves a folder alone, sending what was not ticked to its old parent", async () => {
    const { dinner } = seed();
    setup();
    await flushAsyncEffects();
    await userEvent.click(checkbox("Select folder Soups"));
    await userEvent.click(screen.getByRole("button", { name: "Move selected folders" }));
    await userEvent.click(screen.getByRole("button", { name: "Confirm move" }));
    await userEvent.click(screen.getByRole("button", { name: "Confirm move" }));
    expect(folderParent("Soups")).toBeUndefined();
    expect(stewFolder()).toBe(dinner.id);
  });

  it("takes a ticked recipe along with its ticked folder, past an unticked one", async () => {
    const dinner = createRecipeFolder(bookDoc, "Dinner");
    const pantry = createRecipeFolder(bookDoc, "Pantry", dinner.id);
    const baking = createRecipeFolder(bookDoc, "Baking", pantry.id);
    createRecipe(bookDoc, {
      title: "Cake",
      description: DEFAULT_VERSION_DESCRIPTION,
      parent_folder_id: baking.id,
    });
    setup();
    await flushAsyncEffects();
    await userEvent.click(checkbox("Select folder Pantry"));
    await userEvent.click(checkbox("Select recipe Cake"));
    await userEvent.click(
      screen.getByRole("button", { name: "Move selected recipes and folders" }),
    );
    await userEvent.click(screen.getByRole("button", { name: "Confirm move" }));
    await userEvent.click(screen.getByRole("button", { name: "Confirm move" }));

    expect(folderParent("Pantry")).toBeUndefined();
    expect(folderParent("Baking")).toBe(dinner.id);
    expect(getRecipes(bookDoc)[0]?.parent_folder_id).toBe(pantry.id);
  });

  it("clones a folder when the unticked contents are to stay", async () => {
    const { soups } = seed();
    setup();
    await flushAsyncEffects();
    await userEvent.click(checkbox("Select folder Soups"));
    await userEvent.click(screen.getByRole("button", { name: "Move selected folders" }));
    await userEvent.click(screen.getByRole("button", { name: "Confirm move" }));
    await userEvent.click(screen.getByRole("radio", { name: /^Clone the folder structure/ }));
    await userEvent.click(screen.getByRole("button", { name: "Confirm move" }));
    expect(getRecipeFoldersFlat(bookDoc).filter((f) => f.name === "Soups")).toHaveLength(2);
    expect(stewFolder()).toBe(soups.id);
  });

  it("changes nothing when cancelled, and keeps the selection", async () => {
    const { soups } = seed();
    setup();
    await flushAsyncEffects();
    await userEvent.click(checkbox("Select recipe Stew"));
    await userEvent.click(screen.getByRole("button", { name: "Move selected recipes" }));
    await userEvent.click(screen.getByRole("button", { name: "Cancel move" }));
    expect(stewFolder()).toBe(soups.id);
    expect(checkbox("Select recipe Stew")).toBeChecked();
    expect(screen.getByRole("button", { name: "Move selected recipes" })).toHaveFocus();
  });
});

// One device can delete a folder while another puts a recipe in it, leaving the recipe naming a
// folder the book no longer has.
describe("BulkRecipeEditorPage — recipes in a missing folder", () => {
  const MISSING = fixedId(RecipeFolderId, "missing");
  const seedOrphan = () =>
    createRecipe(bookDoc, {
      title: "Stew",
      description: DEFAULT_VERSION_DESCRIPTION,
      parent_folder_id: MISSING,
    });
  const checkbox = (name: string) => screen.getByRole("checkbox", { name });

  it("lists the recipe", async () => {
    seedOrphan();
    setup();
    await flushAsyncEffects();
    expect(checkbox("Select recipe Stew")).toBeInTheDocument();
  });

  it("moves the recipe into a folder", async () => {
    const dinner = createRecipeFolder(bookDoc, "Dinner");
    seedOrphan();
    setup();
    await flushAsyncEffects();
    await userEvent.click(checkbox("Select recipe Stew"));
    await userEvent.click(screen.getByRole("button", { name: "Move selected recipes" }));
    const dialog = screen.getByRole("dialog");
    await userEvent.click(within(dialog).getByText("Recipes (top level)"));
    const options = screen.getByRole("tree");
    await userEvent.click(within(options).getByText("Dinner"));
    await userEvent.click(screen.getByRole("button", { name: "Confirm move" }));
    expect(getRecipes(bookDoc)[0]?.parent_folder_id).toBe(dinner.id);
    expect(checkbox("Select recipe Stew")).toBeInTheDocument();
  });

  it("keeps the recipe listed when its folder is removed from elsewhere", async () => {
    const soups = createRecipeFolder(bookDoc, "Soups");
    createRecipe(bookDoc, {
      title: "Stew",
      description: DEFAULT_VERSION_DESCRIPTION,
      parent_folder_id: soups.id,
    });
    setup();
    await flushAsyncEffects();
    // Only the folder changes, as when another device's delete arrives.
    act(() => deleteRecipeFolder(bookDoc, soups.id));
    expect(screen.queryByRole("checkbox", { name: "Select folder Soups" })).toBeNull();
    expect(checkbox("Select recipe Stew")).toBeInTheDocument();
  });
});

// One device can delete a folder while another moves a folder into it, leaving the moved folder
// naming a parent the book no longer has.
describe("BulkRecipeEditorPage — folders whose parent is missing", () => {
  it("collapses it with everything else below the top row", async () => {
    putRecipeFolder(bookDoc, {
      id: fixedId(RecipeFolderId, "stews"),
      name: "Stews",
      parent_folder_id: fixedId(RecipeFolderId, "missing"),
      tags: [],
      sort_order: "manual",
    });
    createRecipe(bookDoc, {
      title: "Goulash",
      description: DEFAULT_VERSION_DESCRIPTION,
      parent_folder_id: fixedId(RecipeFolderId, "stews"),
    });
    setup();
    await flushAsyncEffects();
    await userEvent.click(screen.getByRole("button", { name: "Collapse all below Recipes" }));
    expect(screen.getByRole("checkbox", { name: "Select folder Stews" })).toBeInTheDocument();
    expect(screen.queryByRole("checkbox", { name: "Select recipe Goulash" })).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// Filter bar
// ---------------------------------------------------------------------------

describe("BulkRecipeEditorPage — filter", () => {
  const FILTER_CSV = `Unique ID,Type,Description,Default Measurement Type,Labels
------flour,ingredient,Flour,weight,
-------eggs,ingredient,Egg,volume,
------butter,ingredient,Butter,volume,
`;
  const FLOUR = fixedId(IngredientId, "flour");
  const EGG = fixedId(IngredientId, "eggs");
  const BUTTER = fixedId(IngredientId, "butter");

  function sectionWith(...ingredientIds: IngredientId[]) {
    return [
      {
        kind: "section" as const,
        id: fixedId(SectionItemId, "section"),
        contents: ingredientIds.map((ingredient_id, index) => ({
          kind: "ingredient" as const,
          id: fixedId(SectionItemId, `item-${index}`),
          ingredient_id,
        })),
      },
    ];
  }

  /**
   * Pancakes (v "Fluffy": flour, egg) and Toast (v "Plain": butter) at the top, and a Baking folder
   * holding Cake (v "Chocolate": flour, butter; v "Vanilla": flour) beside an empty Dinner folder.
   */
  function seedRecipes() {
    bookDoc = new Y.Doc();
    seedKitchenwareFromCsv(bookDoc, FILTER_CSV);
    const baking = createRecipeFolder(bookDoc, "Baking");
    createRecipeFolder(bookDoc, "Dinner");
    createRecipe(bookDoc, {
      title: "Pancakes",
      description: "Fluffy",
      sections: sectionWith(FLOUR, EGG),
    });
    createRecipe(bookDoc, { title: "Toast", description: "Plain", sections: sectionWith(BUTTER) });
    const cake = createRecipe(bookDoc, {
      title: "Cake",
      description: "Chocolate",
      parent_folder_id: baking.id,
      sections: sectionWith(FLOUR, BUTTER),
    });
    saveRecipe(bookDoc, cake.id, {
      title: cake.title,
      parent_folder_id: baking.id,
      create_new_version: true,
      version: {
        ...cake.versions[0]!,
        description: "Vanilla",
        sections: sectionWith(FLOUR),
        ingredients: [],
      },
    });
  }

  const textFilter = () =>
    screen.getByRole("textbox", { name: "Filter by recipe name or version comment" });
  const recipeCheckbox = (title: string) =>
    screen.queryByRole("checkbox", { name: `Select recipe ${title}` });
  const folderCheckbox = (name: string) =>
    screen.queryByRole("checkbox", { name: `Select folder ${name}` });

  async function pickIngredients(...names: string[]) {
    await userEvent.click(screen.getByRole("textbox", { name: "Filter by ingredients" }));
    for (const name of names) {
      await userEvent.click(screen.getByRole("checkbox", { name }));
    }
    await userEvent.click(screen.getByRole("button", { name: "Accept filter" }));
  }

  it("shows every recipe, and no result count, until something is typed", async () => {
    seedRecipes();
    setup();
    await flushAsyncEffects();
    for (const title of ["Pancakes", "Toast", "Cake"]) expect(recipeCheckbox(title)).not.toBeNull();
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
  });

  it("filters recipes by name and hides folders with nothing shown", async () => {
    seedRecipes();
    setup();
    await flushAsyncEffects();

    await userEvent.type(textFilter(), "cake");

    expect(recipeCheckbox("Cake")).not.toBeNull();
    expect(recipeCheckbox("Pancakes")).not.toBeNull(); // "pancakes" holds "cake"
    expect(recipeCheckbox("Toast")).toBeNull();
    expect(folderCheckbox("Baking")).not.toBeNull();
    expect(folderCheckbox("Dinner")).toBeNull();
    expect(screen.getByRole("status")).toHaveTextContent("2 of 3 recipes shown");
  });

  it("filters by version comment, showing only the versions that match", async () => {
    seedRecipes();
    setup();
    await flushAsyncEffects();
    expect(screen.getByText("Vanilla")).toBeInTheDocument();
    expect(screen.getByText("Chocolate")).toBeInTheDocument();

    await userEvent.type(textFilter(), "vanilla");

    expect(recipeCheckbox("Cake")).not.toBeNull();
    expect(screen.getByText("Vanilla")).toBeInTheDocument();
    expect(screen.queryByText("Chocolate")).not.toBeInTheDocument();
    expect(recipeCheckbox("Toast")).toBeNull();
  });

  it("filters by any of the selected ingredients, version by version", async () => {
    seedRecipes();
    setup();
    await flushAsyncEffects();

    await pickIngredients("Egg", "Butter");

    expect(recipeCheckbox("Pancakes")).not.toBeNull();
    expect(recipeCheckbox("Toast")).not.toBeNull();
    expect(recipeCheckbox("Cake")).not.toBeNull();
    // Cake's "Vanilla" version has neither ingredient.
    expect(screen.getByText("Chocolate")).toBeInTheDocument();
    expect(screen.queryByText("Vanilla")).not.toBeInTheDocument();
  });

  it("filters by all of the selected ingredients", async () => {
    seedRecipes();
    setup();
    await flushAsyncEffects();

    await pickIngredients("Flour", "Butter");
    await userEvent.click(
      screen.getByRole("button", { name: "Recipes with all of the selected ingredients" }),
    );

    expect(recipeCheckbox("Cake")).not.toBeNull();
    expect(screen.getByText("Chocolate")).toBeInTheDocument();
    expect(recipeCheckbox("Pancakes")).toBeNull();
    expect(recipeCheckbox("Toast")).toBeNull();
    expect(screen.getByRole("status")).toHaveTextContent("1 of 3 recipes shown");
  });

  it("marks which of any/all is chosen, and disables both with no ingredient selected", async () => {
    seedRecipes();
    setup();
    await flushAsyncEffects();
    const any = screen.getByRole("button", {
      name: "Recipes with any of the selected ingredients",
    });
    const all = screen.getByRole("button", {
      name: "Recipes with all of the selected ingredients",
    });
    expect(any).toBeDisabled();
    expect(all).toBeDisabled();

    await pickIngredients("Flour");
    expect(any).toHaveAttribute("aria-pressed", "true");
    expect(all).toHaveAttribute("aria-pressed", "false");
    await userEvent.click(all);
    expect(all).toHaveAttribute("aria-pressed", "true");
    expect(any).toHaveAttribute("aria-pressed", "false");
  });

  it("combines the name and ingredient filters", async () => {
    seedRecipes();
    setup();
    await flushAsyncEffects();

    await pickIngredients("Butter");
    await userEvent.type(textFilter(), "toast");

    expect(recipeCheckbox("Toast")).not.toBeNull();
    expect(recipeCheckbox("Cake")).toBeNull();
  });

  it("says so when nothing matches", async () => {
    seedRecipes();
    setup();
    await flushAsyncEffects();
    await userEvent.type(textFilter(), "zzz");
    expect(screen.getByText("No recipes match the filter.")).toBeInTheDocument();
    expect(screen.queryByText(/No recipes yet/)).not.toBeInTheDocument();
  });

  it("Clear filter shows everything again", async () => {
    seedRecipes();
    setup();
    await flushAsyncEffects();
    await userEvent.type(textFilter(), "toast");
    expect(recipeCheckbox("Cake")).toBeNull();

    await userEvent.click(screen.getByRole("button", { name: "Clear filter" }));

    expect(recipeCheckbox("Cake")).not.toBeNull();
    expect(textFilter()).toHaveValue("");
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
  });

  it("the select-all checkbox takes only the recipes the filter shows", async () => {
    seedRecipes();
    setup();
    await flushAsyncEffects();
    await userEvent.type(textFilter(), "toast");

    await userEvent.click(screen.getByRole("checkbox", { name: "Select all recipes" }));
    expect(screen.getByText("1 selected")).toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: "Clear filter" }));
    expect(recipeCheckbox("Toast")).toBeChecked();
    expect(recipeCheckbox("Cake")).not.toBeChecked();
  });

  it("keeps the filter when a folder is collapsed and expanded", async () => {
    seedRecipes();
    setup();
    await flushAsyncEffects();
    await userEvent.type(textFilter(), "cake");
    await userEvent.click(screen.getByRole("button", { name: "Collapse folder Baking" }));
    await userEvent.click(screen.getByRole("button", { name: "Expand folder Baking" }));
    expect(textFilter()).toHaveValue("cake");
    expect(recipeCheckbox("Cake")).not.toBeNull();
    expect(recipeCheckbox("Toast")).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// The root "Recipes" row's checkbox
// ---------------------------------------------------------------------------

describe("BulkRecipeEditorPage — root checkbox", () => {
  /** Pantry > Baking (Cake), Dinner (empty), and Toast at the top level. */
  function seedTree() {
    const pantry = createRecipeFolder(bookDoc, "Pantry");
    const baking = createRecipeFolder(bookDoc, "Baking", pantry.id);
    createRecipeFolder(bookDoc, "Dinner");
    createRecipe(bookDoc, { title: "Cake", description: "v1", parent_folder_id: baking.id });
    createRecipe(bookDoc, { title: "Toast", description: "v1" });
  }

  const root = () => screen.getByRole("checkbox", { name: "Select Recipes folder" });
  const checkbox = (name: string) => screen.getByRole("checkbox", { name });
  const bulkBar = () => screen.queryByRole("region", { name: "Recipe bulk actions" });

  it("has a checkbox on the Recipes row, unticked to start with", async () => {
    seedTree();
    setup();
    await flushAsyncEffects();
    expect(root()).not.toBeChecked();
    expect(bulkBar()).not.toBeInTheDocument();
  });

  it("opens the bulk bar with only Clear and Select all children", async () => {
    seedTree();
    setup();
    await flushAsyncEffects();

    await userEvent.click(root());

    const bar = within(bulkBar()!);
    expect(bar.getByRole("button", { name: "Clear" })).toBeInTheDocument();
    expect(bar.getByRole("button", { name: "Select all children" })).toBeInTheDocument();
    // The placeholder is not itself something to delete, move or export.
    expect(bar.queryByRole("button", { name: /^Delete/ })).not.toBeInTheDocument();
    expect(bar.queryByRole("button", { name: /^Move/ })).not.toBeInTheDocument();
    expect(bar.queryByRole("button", { name: /^Export/ })).not.toBeInTheDocument();
    expect(bar.queryByText(/selected/)).not.toBeInTheDocument();
  });

  it("Select all children ticks every folder and recipe, top level included", async () => {
    seedTree();
    setup();
    await flushAsyncEffects();

    await userEvent.click(root());
    await userEvent.click(screen.getByRole("button", { name: "Select all children" }));

    for (const name of ["Pantry", "Baking", "Dinner"]) {
      expect(checkbox(`Select folder ${name}`)).toBeChecked();
    }
    for (const title of ["Cake", "Toast"]) {
      expect(checkbox(`Select recipe ${title}`)).toBeChecked();
    }
    expect(screen.getByText("2 selected")).toBeInTheDocument();
    expect(screen.getByText("3 folders selected")).toBeInTheDocument();
    // Now there is something to act on, so Delete appears; nothing is left to add.
    expect(
      screen.getByRole("button", { name: "Delete selected recipes and folders" }),
    ).toBeVisible();
    expect(screen.queryByRole("button", { name: "Select all children" })).not.toBeInTheDocument();
  });

  it("selects recipes with no folders in the book", async () => {
    createRecipe(bookDoc, { title: "Toast", description: "v1" });
    setup();
    await flushAsyncEffects();

    await userEvent.click(root());
    await userEvent.click(screen.getByRole("button", { name: "Select all children" }));

    expect(checkbox("Select recipe Toast")).toBeChecked();
  });

  it("offers nothing to select in an empty book, but still opens the bar", async () => {
    setup();
    await flushAsyncEffects();
    await userEvent.click(root());
    expect(bulkBar()).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Select all children" })).not.toBeInTheDocument();
  });

  it("selects the children hidden inside collapsed folders", async () => {
    seedTree();
    setup();
    await flushAsyncEffects();
    await userEvent.click(screen.getByRole("button", { name: "Collapse folder Pantry" }));

    await userEvent.click(root());
    await userEvent.click(screen.getByRole("button", { name: "Select all children" }));
    await userEvent.click(screen.getByRole("button", { name: "Expand folder Pantry" }));

    expect(checkbox("Select folder Baking")).toBeChecked();
    expect(checkbox("Select recipe Cake")).toBeChecked();
  });

  it("Clear unticks the root along with everything else", async () => {
    seedTree();
    setup();
    await flushAsyncEffects();
    await userEvent.click(root());
    await userEvent.click(screen.getByRole("button", { name: "Select all children" }));

    await userEvent.click(screen.getByRole("button", { name: "Clear" }));

    expect(root()).not.toBeChecked();
    expect(bulkBar()).not.toBeInTheDocument();
    expect(checkbox("Select recipe Toast")).not.toBeChecked();
  });

  it("unticking the root closes the bar when nothing else is ticked", async () => {
    seedTree();
    setup();
    await flushAsyncEffects();
    await userEvent.click(root());
    await userEvent.click(root());
    expect(bulkBar()).not.toBeInTheDocument();
  });

  it("keeps the root ticked, and its button, while other rows are ticked on their own", async () => {
    seedTree();
    setup();
    await flushAsyncEffects();
    await userEvent.click(root());
    await userEvent.click(checkbox("Select recipe Toast"));

    expect(root()).toBeChecked();
    expect(screen.getByRole("button", { name: "Select all children" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Delete selected recipes" })).toBeInTheDocument();
  });

  it("with a filter, selects only the recipes and folders it shows", async () => {
    seedTree();
    setup();
    await flushAsyncEffects();
    await userEvent.type(
      screen.getByRole("textbox", { name: "Filter by recipe name or version comment" }),
      "cake",
    );

    await userEvent.click(root());
    await userEvent.click(screen.getByRole("button", { name: "Select all children" }));

    expect(checkbox("Select recipe Cake")).toBeChecked();
    expect(checkbox("Select folder Pantry")).toBeChecked();
    expect(checkbox("Select folder Baking")).toBeChecked();
    expect(screen.getByText("1 selected")).toBeInTheDocument();
    expect(screen.getByText("2 folders selected")).toBeInTheDocument();

    // What the filter hid was never ticked.
    await userEvent.click(screen.getByRole("button", { name: "Clear filter" }));
    expect(checkbox("Select recipe Toast")).not.toBeChecked();
    expect(checkbox("Select folder Dinner")).not.toBeChecked();
  });
});

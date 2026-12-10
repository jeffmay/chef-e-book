import {
  buildFolderTree,
  fixedId,
  RecipeFolderId,
  RecipeId,
  type Recipe,
  type RecipeFolder,
} from "@recipe-book/shared";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";
import {
  DEFAULT_FOLDER_DELETE_CHOICE,
  FolderDeleteChoices,
  folderContentsOf,
  type FolderDeleteChoice,
} from "../FolderDeleteChoices.tsx";

const PANTRY = fixedId(RecipeFolderId, "pantry");
const BAKING = fixedId(RecipeFolderId, "baking");
const SOUPS = fixedId(RecipeFolderId, "soups");
const DINNER = fixedId(RecipeFolderId, "dinner");

function folder(id: RecipeFolderId, name: string, parent?: RecipeFolderId) {
  return {
    id,
    name,
    tags: [],
    sort_order: "manual",
    ...(parent !== undefined && { parent_folder_id: parent }),
  } as const satisfies Omit<RecipeFolder, "children">;
}

// Pantry > Baking, Soups; Dinner
const FLAT = [
  folder(PANTRY, "Pantry"),
  folder(BAKING, "Baking", PANTRY),
  folder(SOUPS, "Soups", PANTRY),
  folder(DINNER, "Dinner"),
];
const TREE = buildFolderTree(FLAT);

function recipe(title: string, parent_folder_id?: RecipeFolderId): Recipe {
  return {
    id: fixedId(RecipeId, title),
    title,
    versions: [],
    created_at: 1_000,
    updated_at: 1_000,
    ...(parent_folder_id !== undefined && { parent_folder_id }),
  };
}

const RECIPES = [recipe("Cake", BAKING), recipe("Bread", BAKING), recipe("Stew", SOUPS)];

function Harness({
  folderIds,
  deletedRecipes = [],
  onChange,
}: {
  folderIds: RecipeFolderId[];
  deletedRecipes?: Recipe[];
  onChange?: (value: FolderDeleteChoice) => void;
}) {
  const [value, setValue] = useState<FolderDeleteChoice>(DEFAULT_FOLDER_DELETE_CHOICE);
  return (
    <FolderDeleteChoices
      folderIds={folderIds}
      flatFolders={FLAT}
      folderTree={TREE}
      recipes={RECIPES.filter((r) => !deletedRecipes.some((d) => d.id === r.id))}
      deletedRecipes={deletedRecipes}
      value={value}
      onChange={(next) => {
        setValue(next);
        onChange?.(next);
      }}
    />
  );
}

describe("FolderDeleteChoices", () => {
  it("only says a folder is empty, with no choice to make", () => {
    render(<Harness folderIds={[DINNER]} />);
    expect(screen.getByText("This folder is empty.")).toBeInTheDocument();
    expect(screen.queryByRole("radio")).not.toBeInTheDocument();
  });

  it("does not call a folder empty when everything inside it is selected too", () => {
    render(<Harness folderIds={[SOUPS]} deletedRecipes={[recipe("Stew", SOUPS)]} />);
    expect(
      screen.getByText("Everything inside this folder is also selected, so it will be deleted."),
    ).toBeInTheDocument();
    expect(screen.queryByText("This folder is empty.")).not.toBeInTheDocument();
    expect(screen.queryByRole("radio")).not.toBeInTheDocument();
  });

  it("says the same for several folders whose subfolders are selected", () => {
    render(<Harness folderIds={[PANTRY, BAKING, SOUPS]} deletedRecipes={RECIPES} />);
    expect(
      screen.getByText("Everything inside these folders is also selected, so it will be deleted."),
    ).toBeInTheDocument();
  });

  it("defaults to moving what is inside to the folder's own parent", () => {
    render(<Harness folderIds={[BAKING]} />);
    expect(screen.getByRole("radio", { name: /Move 0 subfolders and 2 recipes to/ })).toBeChecked();
    expect(screen.getByRole("combobox", { name: "Move what is inside to" })).toHaveValue("parent");
    expect(screen.getByRole("radio", { name: "Delete everything inside" })).not.toBeChecked();
  });

  it("counts the singular correctly", () => {
    render(<Harness folderIds={[SOUPS]} />);
    expect(screen.getByRole("radio", { name: /Move 0 subfolders and 1 recipe to/ })).toBeChecked();
  });

  it("offers the top level and the folders that are not being deleted, indented", () => {
    render(<Harness folderIds={[PANTRY]} />);
    const select = screen.getByRole("combobox", { name: "Move what is inside to" });
    const labels = within(select)
      .getAllByRole("option")
      .map((o) => o.textContent?.replace(/\u00a0/g, "_"));
    // Pantry and everything under it is out; only Dinner remains.
    expect(labels).toEqual(["Its parent", "Recipes (top level)", "Dinner"]);
  });

  it("indents nested destinations and says 'each folder' for several folders", () => {
    render(<Harness folderIds={[DINNER, SOUPS]} />);
    const labels = within(screen.getByRole("combobox", { name: "Move what is inside to" }))
      .getAllByRole("option")
      .map((o) => o.textContent?.replace(/\u00a0/g, "_"));
    expect(labels).toEqual(["Each folder's parent", "Recipes (top level)", "Pantry", "__Baking"]);
  });

  it("reports the chosen destination", async () => {
    const onChange = vi.fn();
    render(<Harness folderIds={[BAKING]} onChange={onChange} />);
    const select = screen.getByRole("combobox", { name: "Move what is inside to" });

    await userEvent.selectOptions(select, "root");
    expect(onChange).toHaveBeenLastCalledWith({ mode: "move", destination: { kind: "root" } });

    await userEvent.selectOptions(select, `folder:${SOUPS}`);
    expect(onChange).toHaveBeenLastCalledWith({
      mode: "move",
      destination: { kind: "folder", folder_id: SOUPS },
    });
  });

  it("switches to deleting, listing the recipes that would go", async () => {
    render(<Harness folderIds={[PANTRY]} />);
    await userEvent.click(screen.getByRole("radio", { name: "Delete everything inside" }));

    expect(screen.getByText(/2 subfolders and 3 recipes will be deleted:/)).toBeInTheDocument();
    for (const title of ["Cake", "Bread", "Stew"]) {
      expect(screen.getByText(title)).toBeInTheDocument();
    }
    expect(screen.getByRole("combobox", { name: "Move what is inside to" })).toBeDisabled();
  });

  it("goes back to moving to the folder's parent", async () => {
    const onChange = vi.fn();
    render(<Harness folderIds={[BAKING]} onChange={onChange} />);
    await userEvent.click(screen.getByRole("radio", { name: "Delete everything inside" }));
    await userEvent.click(screen.getByRole("radio", { name: /Move 0 subfolders/ }));
    expect(onChange).toHaveBeenLastCalledWith(DEFAULT_FOLDER_DELETE_CHOICE);
  });
});

describe("folderContentsOf", () => {
  it("turns the choice into what the store takes", () => {
    expect(folderContentsOf({ mode: "delete" })).toEqual({ kind: "delete" });
    expect(folderContentsOf(DEFAULT_FOLDER_DELETE_CHOICE)).toEqual({
      kind: "move",
      to: { kind: "parent" },
    });
    expect(
      folderContentsOf({ mode: "move", destination: { kind: "folder", folder_id: DINNER } }),
    ).toEqual({ kind: "move", to: { kind: "folder", folder_id: DINNER } });
  });
});

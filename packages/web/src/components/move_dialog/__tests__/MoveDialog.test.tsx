import {
  fixedId,
  type Recipe,
  type RecipeFolder,
  RecipeFolderId,
  RecipeId,
} from "@recipe-book/shared";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { TreeNode } from "primereact/treenode";
import type { TreeSelectChangeEvent } from "primereact/treeselect";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { MoveDialog, type MoveDialogProps } from "../MoveDialog.tsx";

type MockTreeSelectProps = {
  value: string | null | undefined;
  onChange: (e: TreeSelectChangeEvent) => void;
  ariaLabel: string | undefined;
  options: TreeNode[] | undefined;
};

// A native <select> of every node, standing in for the popup tree.
vi.mock("primereact/treeselect", () => ({
  TreeSelect: ({ value, onChange, ariaLabel, options }: MockTreeSelectProps) => {
    const flatten = (nodes: TreeNode[]): TreeNode[] =>
      nodes.flatMap((n) => [n, ...flatten(n.children ?? [])]);
    return (
      <select
        aria-label={ariaLabel}
        value={value ?? ""}
        onChange={(e) =>
          onChange({
            value: e.target.value,
            originalEvent: e,
            stopPropagation: () => e.stopPropagation(),
            preventDefault: () => e.preventDefault(),
            target: { name: "", id: "", value: e.target.value },
          })
        }
      >
        {flatten(options ?? []).map((n) => (
          <option key={String(n.key)} value={String(n.key)}>
            {String(n.label)}
          </option>
        ))}
      </select>
    );
  },
}));

const BAKING = fixedId(RecipeFolderId, "baking");
const COOKIES = fixedId(RecipeFolderId, "cookies");
const DINNER = fixedId(RecipeFolderId, "dinner");
const CAKE = fixedId(RecipeId, "cake");

function folder(
  id: RecipeFolderId,
  name: string,
  parent_folder_id?: RecipeFolderId,
): Omit<RecipeFolder, "children"> {
  return {
    id,
    name,
    tags: [],
    sort_order: "manual",
    ...(parent_folder_id !== undefined && { parent_folder_id }),
  };
}

const FOLDERS = [
  folder(BAKING, "Baking"),
  folder(COOKIES, "Cookies", BAKING),
  folder(DINNER, "Dinner"),
];

const RECIPES = [
  {
    id: CAKE,
    title: "Cake",
    parent_folder_id: BAKING,
    versions: [],
    created_at: 0,
    updated_at: 0,
  },
] as const satisfies Recipe[];

const onMove = vi.fn();
const onCancel = vi.fn();
const onCreateFolder = vi.fn();

beforeEach(() => {
  vi.clearAllMocks();
});

function setup(props: Partial<MoveDialogProps> = {}) {
  const all = {
    folderIds: [BAKING],
    recipeIds: [],
    flatFolders: FOLDERS,
    recipes: RECIPES,
    onCreateFolder,
    onMove,
    onCancel,
    ...props,
  } as const satisfies MoveDialogProps;
  return render(<MoveDialog {...all} />);
}

const destination = () => screen.getByRole("combobox", { name: "Move to folder" });
const confirm = () => userEvent.click(screen.getByRole("button", { name: "Confirm move" }));

describe("MoveDialog — choosing a folder", () => {
  it("names what is moving", () => {
    setup({ recipeIds: [CAKE] });
    expect(screen.getByRole("dialog", { name: "Move 1 recipe and 1 folder" })).toBeInTheDocument();
  });

  it("offers the top level and every folder except the ticked ones and those inside them", () => {
    setup();
    expect(screen.getAllByRole("option").map((o) => o.textContent)).toEqual([
      "Recipes (top level)",
      "Dinner",
    ]);
  });

  it("moves straight away when nothing is left behind", async () => {
    setup({ folderIds: [], recipeIds: [CAKE] });
    await userEvent.selectOptions(destination(), DINNER);
    await confirm();
    expect(onMove).toHaveBeenCalledWith(DINNER, "move_to_parent");
  });

  it("can go back to the top level after picking a folder", async () => {
    setup({ folderIds: [], recipeIds: [CAKE] });
    await userEvent.selectOptions(destination(), DINNER);
    await userEvent.selectOptions(destination(), "Recipes (top level)");
    await confirm();
    expect(onMove).toHaveBeenCalledWith(undefined, "move_to_parent");
  });

  it("does not ask about orphans when every child is ticked", async () => {
    setup({ folderIds: [BAKING, COOKIES], recipeIds: [CAKE] });
    await userEvent.selectOptions(destination(), DINNER);
    await confirm();
    expect(onMove).toHaveBeenCalledWith(DINNER, "move_to_parent");
  });

  it("cancels on the Cancel button and on Escape", async () => {
    setup();
    await userEvent.click(screen.getByRole("button", { name: "Cancel move" }));
    screen.getByRole("dialog").focus();
    await userEvent.keyboard("{Escape}");
    expect(onCancel).toHaveBeenCalledTimes(2);
    expect(onMove).not.toHaveBeenCalled();
  });

  it("will not move into a folder that has since been deleted, and says why", async () => {
    const view = setup({ folderIds: [], recipeIds: [CAKE] });
    await userEvent.selectOptions(destination(), DINNER);
    view.rerender(
      <MoveDialog
        folderIds={[]}
        recipeIds={[CAKE]}
        flatFolders={FOLDERS.filter((f) => f.id !== DINNER)}
        recipes={RECIPES}
        onCreateFolder={onCreateFolder}
        onMove={onMove}
        onCancel={onCancel}
      />,
    );
    expect(screen.getByRole("button", { name: "Confirm move" })).toBeDisabled();
    expect(screen.getByRole("alert")).toHaveTextContent("no longer available");
    screen.getByRole("dialog").focus();
    await userEvent.keyboard("{Enter}");
    expect(onMove).not.toHaveBeenCalled();
  });
});

describe("MoveDialog — contents left behind", () => {
  async function reachOrphanStep() {
    setup();
    await userEvent.selectOptions(destination(), DINNER);
    await confirm();
  }

  it("asks before moving, naming the folders", async () => {
    await reachOrphanStep();
    expect(onMove).not.toHaveBeenCalled();
    expect(screen.getByRole("listitem")).toHaveTextContent("Baking");
    expect(
      screen.getByRole("radio", { name: "Move all orphaned children to their parent folder" }),
    ).toBeChecked();
  });

  it("moves with the default choice on Enter", async () => {
    await reachOrphanStep();
    await userEvent.keyboard("{Enter}");
    expect(onMove).toHaveBeenCalledWith(DINNER, "move_to_parent");
  });

  it("moves by cloning the folder structure when that is chosen", async () => {
    await reachOrphanStep();
    await userEvent.click(
      screen.getByRole("radio", {
        name: "Clone the folder structure and leave unselected children where they are",
      }),
    );
    await confirm();
    expect(onMove).toHaveBeenCalledWith(DINNER, "clone_folders");
  });

  it.each([
    ["deleted", FOLDERS.filter((f) => f.id !== DINNER)],
    [
      "moved into a ticked folder",
      FOLDERS.map((f) => (f.id === DINNER ? folder(DINNER, "Dinner", BAKING) : f)),
    ],
  ])("goes back to choosing when the destination is %s elsewhere", async (_, flatFolders) => {
    const props = {
      folderIds: [BAKING],
      recipeIds: [],
      flatFolders: FOLDERS,
      recipes: RECIPES,
      onCreateFolder,
      onMove,
      onCancel,
    } as const satisfies MoveDialogProps;
    const view = render(<MoveDialog {...props} />);
    await userEvent.selectOptions(destination(), DINNER);
    await confirm();
    view.rerender(<MoveDialog {...props} flatFolders={flatFolders} />);

    expect(screen.getByRole("alert")).toHaveTextContent("no longer available");
    expect(screen.getByRole("button", { name: "Confirm move" })).toBeDisabled();
    await userEvent.keyboard("{Enter}");
    expect(onMove).not.toHaveBeenCalled();

    // Choosing again stays on this step until Move is pressed.
    await userEvent.selectOptions(destination(), "Recipes (top level)");
    expect(screen.queryByRole("alert")).toBeNull();
    expect(destination()).toBeInTheDocument();
    await confirm();
    await confirm();
    expect(onMove).toHaveBeenCalledWith(undefined, "move_to_parent");
  });

  it("keeps the list of folders up to date while it is open", async () => {
    const view = setup();
    await userEvent.selectOptions(destination(), DINNER);
    await confirm();
    expect(screen.getByRole("listitem")).toHaveTextContent("Baking");
    view.rerender(
      <MoveDialog
        folderIds={[BAKING]}
        recipeIds={[]}
        flatFolders={FOLDERS.filter((f) => f.id !== COOKIES)}
        recipes={[]}
        onCreateFolder={onCreateFolder}
        onMove={onMove}
        onCancel={onCancel}
      />,
    );
    expect(screen.queryByRole("listitem")).toBeNull();
  });

  it("can be cancelled", async () => {
    await reachOrphanStep();
    await userEvent.click(screen.getByRole("button", { name: "Cancel move" }));
    expect(onCancel).toHaveBeenCalled();
    expect(onMove).not.toHaveBeenCalled();
  });
});

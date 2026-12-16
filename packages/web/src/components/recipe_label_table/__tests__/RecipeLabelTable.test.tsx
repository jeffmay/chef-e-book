import {
  fixedId,
  makeRecipeLabel,
  RecipeId,
  RecipeLabelId,
  type Recipe,
  type RecipeLabel,
} from "@recipe-book/shared";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { RecipeLabelTable } from "../RecipeLabelTable.tsx";

const CHINESE = makeRecipeLabel(fixedId(RecipeLabelId, "chn"), "cuisine", "chinese");
const DINNER = makeRecipeLabel(fixedId(RecipeLabelId, "din"), "category", "dinner");
const LUNCH = makeRecipeLabel(fixedId(RecipeLabelId, "lun"), "category", "lunch");
const LABELS = [CHINESE, DINNER, LUNCH] as const satisfies RecipeLabel[];

function recipe(title: string, labels: RecipeLabel[]): Recipe {
  return {
    id: fixedId(RecipeId, title),
    title,
    versions: [],
    created_at: 1_000,
    updated_at: 1_000,
    ...(labels.length > 0 && { labels: labels.map((l) => l.id) }),
  };
}

const RECIPES = [
  recipe("Dumplings", [CHINESE, DINNER]),
  recipe("Noodles", [CHINESE, DINNER, LUNCH]),
  recipe("Toast", []),
] as const satisfies Recipe[];

const onDelete = vi.fn();

beforeEach(() => {
  onDelete.mockClear();
});

function setup(labels: RecipeLabel[] = LABELS, recipes: Recipe[] = RECIPES) {
  return render(<RecipeLabelTable labels={labels} recipes={recipes} onDelete={onDelete} />);
}

async function expand() {
  await userEvent.click(screen.getByRole("button", { name: /Recipe labels/ }));
}

async function tick(...names: string[]) {
  for (const name of names) {
    await userEvent.click(screen.getByRole("checkbox", { name: `Select recipe label ${name}` }));
  }
}

describe("RecipeLabelTable — panel", () => {
  it("renders nothing while the book has no recipe labels", () => {
    const { container } = setup([]);
    expect(container).toBeEmptyDOMElement();
  });

  it("starts folded, showing how many labels there are", () => {
    setup();
    const toggle = screen.getByRole("button", { name: /Recipe labels/ });
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(toggle).toHaveTextContent("3");
    expect(screen.queryByRole("table")).not.toBeInTheDocument();
  });

  it("lists every label with the number of recipes that carry it", async () => {
    setup();
    await expand();
    const table = screen.getByRole("table", { name: "Recipe label list" });
    const rowFor = (name: string) =>
      within(table).getByText(name).closest("tr") as HTMLTableRowElement;
    expect(within(rowFor("cuisine:chinese")).getByText("2")).toBeInTheDocument();
    expect(within(rowFor("category:dinner")).getByText("2")).toBeInTheDocument();
    expect(within(rowFor("category:lunch")).getByText("1")).toBeInTheDocument();
  });

  it("counts a label a recipe carries once", async () => {
    const doubled = {
      ...recipe("Odd", []),
      labels: [LUNCH.id, LUNCH.id],
    } as const satisfies Recipe;
    setup([LUNCH], [doubled]);
    await expand();
    expect(
      within(screen.getByText("category:lunch").closest("tr") as HTMLElement).getByText("1"),
    ).toBeInTheDocument();
  });
});

describe("RecipeLabelTable — selection", () => {
  it("shows the bulk bar once a label is ticked, and hides it on Clear", async () => {
    setup();
    await expand();
    expect(screen.queryByRole("region", { name: "Recipe label bulk actions" })).toBeNull();

    await tick("category:dinner");
    expect(screen.getByRole("region", { name: "Recipe label bulk actions" })).toBeInTheDocument();
    expect(screen.getByText("1 selected")).toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: "Clear" }));
    expect(screen.queryByRole("region", { name: "Recipe label bulk actions" })).toBeNull();
  });

  it("selects and unselects every label from the header checkbox", async () => {
    setup();
    await expand();
    const all = screen.getByRole("checkbox", { name: "Select all recipe labels" });
    await userEvent.click(all);
    expect(screen.getByText("3 selected")).toBeInTheDocument();
    expect(all).toBeChecked();

    await userEvent.click(all);
    expect(screen.queryByText("3 selected")).not.toBeInTheDocument();
  });

  it("drops a label that disappears from the book out of the selection", async () => {
    const { rerender } = setup();
    await expand();
    await tick("category:dinner", "category:lunch");
    expect(screen.getByText("2 selected")).toBeInTheDocument();

    rerender(<RecipeLabelTable labels={[CHINESE, DINNER]} recipes={RECIPES} onDelete={onDelete} />);
    expect(screen.getByText("1 selected")).toBeInTheDocument();
  });
});

describe("RecipeLabelTable — delete", () => {
  async function openConfirm(...names: string[]) {
    setup();
    await expand();
    await tick(...names);
    await userEvent.click(screen.getByRole("button", { name: "Delete selected recipe labels" }));
  }

  it("asks first, and deletes nothing until confirmed", async () => {
    await openConfirm("category:dinner", "category:lunch");
    expect(
      screen.getByRole("dialog", { name: "Confirm delete recipe labels" }),
    ).toBeInTheDocument();
    expect(screen.getByText("Delete 2 recipe labels?")).toBeInTheDocument();
    expect(onDelete).not.toHaveBeenCalled();
  });

  it("names the recipes that will lose the labels", async () => {
    await openConfirm("category:lunch");
    const dialog = screen.getByRole("dialog");
    expect(within(dialog).getByText(/1 recipe will lose this label/)).toBeInTheDocument();
    expect(within(dialog).getByText("Noodles")).toBeInTheDocument();
    expect(within(dialog).queryByText("Dumplings")).not.toBeInTheDocument();
  });

  it("lists each affected recipe once even when several chosen labels are on it", async () => {
    await openConfirm("category:dinner", "cuisine:chinese");
    const dialog = screen.getByRole("dialog");
    expect(within(dialog).getByText(/2 recipes will lose these labels/)).toBeInTheDocument();
    expect(within(dialog).getAllByText("Noodles")).toHaveLength(1);
  });

  it("says so when no recipe carries the labels", async () => {
    setup([...LABELS], [recipe("Toast", [])]);
    await expand();
    await tick("category:lunch");
    await userEvent.click(screen.getByRole("button", { name: "Delete selected recipe labels" }));
    expect(screen.getByText("No recipes carry this label.")).toBeInTheDocument();
  });

  it("deletes the chosen labels on confirm, then clears the selection", async () => {
    await openConfirm("category:dinner", "category:lunch");
    await userEvent.click(screen.getByRole("button", { name: "Confirm delete" }));

    expect(onDelete).toHaveBeenCalledOnce();
    expect([...(onDelete.mock.calls[0]?.[0] ?? [])].sort()).toEqual([DINNER.id, LUNCH.id].sort());
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "Recipe label bulk actions" })).toBeNull();
  });

  it("deletes nothing on cancel and returns focus to the Delete button", async () => {
    await openConfirm("category:dinner");
    await userEvent.click(screen.getByRole("button", { name: "Cancel delete" }));

    expect(onDelete).not.toHaveBeenCalled();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Delete selected recipe labels" })).toHaveFocus();
    expect(screen.getByText("1 selected")).toBeInTheDocument();
  });

  it("cancels on Escape", async () => {
    await openConfirm("category:dinner");
    await userEvent.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(onDelete).not.toHaveBeenCalled();
  });
});

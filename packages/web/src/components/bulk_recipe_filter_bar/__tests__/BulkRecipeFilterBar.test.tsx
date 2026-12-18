import { fixedId, IngredientId } from "@recipe-book/shared";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { BulkRecipeFilterBar } from "../BulkRecipeFilterBar.tsx";
import { NO_RECIPE_FILTER, type BulkRecipeFilter } from "../bulkRecipeFilter.ts";

const FLOUR = fixedId(IngredientId, "flour");
const EGG = fixedId(IngredientId, "egg");
const EGG_TWIN = fixedId(IngredientId, "egg-twin");

const INGREDIENTS = [
  { id: FLOUR, name: "Flour" },
  { id: EGG, name: "Egg" },
  // Two ingredients sharing a name (older data) are picked together.
  { id: EGG_TWIN, name: "Egg" },
];

function setup(patch: Partial<BulkRecipeFilter> = {}, counts = { shown: 3, total: 5 }) {
  const onChange = vi.fn();
  const filter: BulkRecipeFilter = { ...NO_RECIPE_FILTER, ingredient_ids: [], ...patch };
  render(
    <BulkRecipeFilterBar
      filter={filter}
      ingredients={INGREDIENTS}
      shownRecipeCount={counts.shown}
      totalRecipeCount={counts.total}
      onChange={onChange}
    />,
  );
  return { onChange };
}

const textBox = () =>
  screen.getByRole("textbox", { name: "Filter by recipe name or version comment" });
const anyButton = () =>
  screen.getByRole("button", { name: "Recipes with any of the selected ingredients" });
const allButton = () =>
  screen.getByRole("button", { name: "Recipes with all of the selected ingredients" });

describe("BulkRecipeFilterBar", () => {
  it("is a labelled search region with a named text field", () => {
    setup();
    expect(screen.getByRole("search", { name: "Filter recipes" })).toBeInTheDocument();
    expect(screen.getByLabelText("Name or comment")).toBe(textBox());
  });

  it("shows the text it was given, and reports each typed character", async () => {
    const { onChange } = setup({ text: "pa" });
    expect(textBox()).toHaveValue("pa");
    await userEvent.type(textBox(), "s");
    expect(onChange).toHaveBeenLastCalledWith({
      ...NO_RECIPE_FILTER,
      ingredient_ids: [],
      text: "pas",
    });
  });

  it("lists each ingredient name once, in order", async () => {
    setup();
    await userEvent.click(screen.getByRole("textbox", { name: "Filter by ingredients" }));
    expect(screen.getAllByRole("checkbox").map((box) => box.getAttribute("aria-label"))).toEqual([
      "Egg",
      "Flour",
    ]);
  });

  it("reports the ids of every ingredient with a picked name", async () => {
    const { onChange } = setup();
    await userEvent.click(screen.getByRole("textbox", { name: "Filter by ingredients" }));
    await userEvent.click(screen.getByRole("checkbox", { name: "Egg" }));
    expect(onChange).toHaveBeenLastCalledWith({
      ...NO_RECIPE_FILTER,
      ingredient_ids: [EGG, EGG_TWIN],
    });
  });

  it("shows the picked ingredient by name", () => {
    setup({ ingredient_ids: [FLOUR] });
    expect(screen.getByRole("textbox", { name: "Filter by ingredients" })).toHaveValue("Flour");
  });

  it("disables Any and All until an ingredient is picked", () => {
    setup();
    expect(anyButton()).toBeDisabled();
    expect(allButton()).toBeDisabled();
  });

  it("marks the chosen mode and switches it", async () => {
    const { onChange } = setup({ ingredient_ids: [FLOUR] });
    expect(anyButton()).toHaveAttribute("aria-pressed", "true");
    expect(allButton()).toHaveAttribute("aria-pressed", "false");
    await userEvent.click(allButton());
    expect(onChange).toHaveBeenCalledWith({
      ...NO_RECIPE_FILTER,
      ingredient_ids: [FLOUR],
      ingredient_mode: "all",
    });
  });

  it("shows no count or Clear button while the filter is empty", () => {
    setup();
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Clear filter" })).not.toBeInTheDocument();
  });

  it("shows how many recipes are shown, with a Clear button that empties the filter", async () => {
    const { onChange } = setup({ text: "x", ingredient_ids: [FLOUR] }, { shown: 1, total: 1 });
    expect(screen.getByRole("status")).toHaveTextContent("1 of 1 recipe shown");
    await userEvent.click(screen.getByRole("button", { name: "Clear filter" }));
    expect(onChange).toHaveBeenCalledWith({ ...NO_RECIPE_FILTER, ingredient_ids: [] });
  });

  it("counts plural recipes", () => {
    setup({ text: "x" }, { shown: 3, total: 5 });
    expect(screen.getByRole("status")).toHaveTextContent("3 of 5 recipes shown");
  });
});

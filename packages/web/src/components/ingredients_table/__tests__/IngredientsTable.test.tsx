import {
  IngredientId,
  KitchenwareLabelId,
  fixedId,
  type Ingredient,
  type KitchenwareKind,
  type KitchenwareLabel,
} from "@recipe-book/shared";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ComponentProps } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { IngredientsTable } from "../IngredientsTable.tsx";

vi.mock("primereact/treeselect", async () => ({
  TreeSelect: (await import("./mockTreeSelect.tsx")).MockTreeSelect,
}));

const DAIRY = {
  kind: "ingredient",
  id: fixedId(IngredientId, "dairy"),
  name: "Dairy",
  default_measurement_value: { value: { numerator: 1, denominator: 1 }, unit: "cup" },
  labels: new Set<KitchenwareLabelId>(),
} as const satisfies Ingredient;
const BUTTER = {
  kind: "ingredient",
  id: fixedId(IngredientId, "butter"),
  name: "Butter",
  default_measurement_value: { value: { numerator: 1, denominator: 1 }, unit: "cup" },
  labels: new Set([fixedId(KitchenwareLabelId, "fat"), fixedId(KitchenwareLabelId, "sol")]),
  parent_id: fixedId(IngredientId, "dairy"),
} as const satisfies Ingredient;
const FLOUR = {
  kind: "ingredient",
  id: fixedId(IngredientId, "flour"),
  name: "Flour",
  default_measurement_value: { value: { numerator: 1, denominator: 1 }, unit: "cup" },
  labels: new Set([fixedId(KitchenwareLabelId, "bak")]),
} as const satisfies Ingredient;
const CHEESE = {
  kind: "ingredient",
  id: fixedId(IngredientId, "cheese"),
  name: "Cheese",
  default_measurement_value: { value: { numerator: 1, denominator: 1 }, unit: "oz" },
  labels: new Set([fixedId(KitchenwareLabelId, "sol")]),
} as const satisfies Ingredient;

const FAT_LABEL = {
  label_type: "kitchenware",
  id: fixedId(KitchenwareLabelId, "fat"),
  name: "fat",
  kinds: new Set<KitchenwareKind>(["ingredient"]),
} as const satisfies KitchenwareLabel;
const SOLID_LABEL = {
  label_type: "kitchenware",
  id: fixedId(KitchenwareLabelId, "sol"),
  name: "solid",
  kinds: new Set<KitchenwareKind>(["ingredient"]),
} as const satisfies KitchenwareLabel;

const onRename = vi.fn();
const onSetMeasurementValue = vi.fn();
const onSetLabels = vi.fn();
const onSetParent = vi.fn();
const onAddLabels = vi.fn();
const onRemoveLabels = vi.fn();
const onBulkSetMeasurementValue = vi.fn();
const onBulkSetParent = vi.fn();

function setup(
  ingredients: Ingredient[] = [DAIRY, BUTTER, FLOUR, CHEESE],
  labels: KitchenwareLabel[] = [],
  extra: Partial<ComponentProps<typeof IngredientsTable>> = {},
) {
  return render(
    <IngredientsTable
      {...extra}
      ingredients={ingredients}
      labels={labels}
      onRename={onRename}
      onSetMeasurementValue={onSetMeasurementValue}
      onSetLabels={onSetLabels}
      onSetParent={onSetParent}
      onAddLabels={onAddLabels}
      onRemoveLabels={onRemoveLabels}
      onBulkSetMeasurementValue={onBulkSetMeasurementValue}
      onBulkSetParent={onBulkSetParent}
    />,
  );
}

function getRegion() {
  return screen.getByRole("region", { name: "Ingredient list" });
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("IngredientsTable — rendering", () => {
  it("renders the ingredient list region", () => {
    setup();
    expect(getRegion()).toBeInTheDocument();
  });

  it("renders root-level ingredients", async () => {
    setup();
    expect(await screen.findByText("Dairy")).toBeInTheDocument();
    expect(await screen.findByText("Flour")).toBeInTheDocument();
    expect(await screen.findByText("Cheese")).toBeInTheDocument();
  });

  it("renders column headers", () => {
    setup();
    expect(screen.getByText("Name")).toBeInTheDocument();
    expect(screen.getByText("Default Value")).toBeInTheDocument();
    expect(screen.getByText("Parent")).toBeInTheDocument();
  });

  it("shows empty message when no ingredients", () => {
    setup([]);
    expect(screen.getByText("No ingredients match the current filter.")).toBeInTheDocument();
  });
});

describe("IngredientsTable — tree expand/collapse", () => {
  it("hides child rows by default (collapsed)", () => {
    setup();
    expect(screen.queryByText("Butter")).not.toBeInTheDocument();
  });

  it("expands children on toggler click", async () => {
    setup();
    await screen.findByText("Dairy");
    const togglers = screen
      .getAllByRole("button")
      .filter((b) => b.classList.contains("p-treetable-toggler"));
    await userEvent.click(togglers[0]!);
    expect(screen.getByText("Butter")).toBeInTheDocument();
  });

  it("collapses children on second toggler click", async () => {
    setup();
    await screen.findByText("Dairy");
    const togglers = () =>
      screen.getAllByRole("button").filter((b) => b.classList.contains("p-treetable-toggler"));
    await userEvent.click(togglers()[0]!);
    expect(screen.getByText("Butter")).toBeInTheDocument();
    await userEvent.click(togglers()[0]!);
    expect(screen.queryByText("Butter")).not.toBeInTheDocument();
  });
});

describe("IngredientsTable — depth lines", () => {
  function depthLineCount(name: string): number {
    const cell = screen
      .getByRole("button", { name: `Edit name for ${name}` })
      .closest(".ingredients-table-name-cell");
    return cell?.querySelectorAll(".ingredients-table-depth-line").length ?? -1;
  }

  it("renders no depth lines for root ingredients", async () => {
    setup();
    await screen.findByText("Flour");
    expect(depthLineCount("Flour")).toBe(0);
    expect(depthLineCount("Dairy")).toBe(0);
  });

  it("renders one depth line per nesting level", async () => {
    setup();
    await screen.findByText("Dairy");
    const togglers = screen
      .getAllByRole("button")
      .filter((b) => b.classList.contains("p-treetable-toggler"));
    await userEvent.click(togglers[0]!);
    // Butter is nested one level under Dairy.
    expect(depthLineCount("Butter")).toBe(1);
  });
});

describe("IngredientsTable — narrow-view column hiding", () => {
  // The Default Value and Parent columns are hidden below 450px (edited via the
  // bulk bar instead). Media queries can't be exercised in jsdom, so assert the
  // marker classes the CSS targets are present on every cell of those columns,
  // and absent from the Name/Labels columns.
  it("tags the Default Value column cells with ingredients-table-col--measurement", async () => {
    setup();
    await screen.findByText("Flour");
    expect(screen.getByText("Default Value").closest("th")).toHaveClass(
      "ingredients-table-col--measurement",
    );
    expect(
      screen.getByRole("button", { name: "Edit default measurement for Flour" }).closest("td"),
    ).toHaveClass("ingredients-table-col--measurement");
  });

  it("tags the Parent column cells with ingredients-table-col--parent", async () => {
    setup();
    await screen.findByText("Flour");
    expect(screen.getByText("Parent").closest("th")).toHaveClass("ingredients-table-col--parent");
    expect(screen.getByRole("button", { name: "Edit parent for Flour" }).closest("td")).toHaveClass(
      "ingredients-table-col--parent",
    );
  });

  it("does not tag the Name or Labels columns with the hide classes", async () => {
    setup();
    await screen.findByText("Flour");
    const nameCell = screen.getByRole("button", { name: "Edit name for Flour" }).closest("td");
    const labelsCell = screen.getByRole("button", { name: "Edit labels for Flour" }).closest("td");
    expect(nameCell).not.toHaveClass("ingredients-table-col--measurement");
    expect(nameCell).not.toHaveClass("ingredients-table-col--parent");
    expect(labelsCell).not.toHaveClass("ingredients-table-col--measurement");
    expect(labelsCell).not.toHaveClass("ingredients-table-col--parent");
  });
});

describe("IngredientsTable.css — narrow-view column hiding", () => {
  const css = readFileSync(
    resolve(dirname(fileURLToPath(import.meta.url)), "../IngredientsTable.css"),
    "utf8",
  );

  it("hides the measurement and parent columns below 450px", () => {
    const media = /@media\s*\(max-width:\s*449(?:\.\d+)?px\)\s*\{([\s\S]*?)\}\s*\}/.exec(css);
    expect(media).not.toBeNull();
    const block = media?.[1] ?? "";
    expect(block).toMatch(/\.ingredients-table-col--measurement/);
    expect(block).toMatch(/\.ingredients-table-col--parent/);
    expect(block).toMatch(/display:\s*none/);
  });
});

describe("IngredientsTable.css — overlapping cell editor stacking", () => {
  const css = readFileSync(
    resolve(dirname(fileURLToPath(import.meta.url)), "../IngredientsTable.css"),
    "utf8",
  );

  it("gives every in-cell editor a solid background and a base z-index", () => {
    const base =
      /\.ingredients-table-wrapper \.p-treetable-tbody \.ingredients-table-editing,\s*\.ingredients-table-wrapper \.p-treetable-tbody \.measurement-editor-root--open,\s*\.ingredients-table-wrapper \.p-treetable-tbody \.ingredients-table-label-editor\s*\{([\s\S]*?)\}/.exec(
        css,
      );
    expect(base).not.toBeNull();
    const block = base?.[1] ?? "";
    expect(block).toMatch(/position:\s*relative/);
    expect(block).toMatch(/z-index:\s*1\b/);
    expect(block).toMatch(/background:\s*var\(--color-bg\)/);
  });

  it("raises the currently-focused editor above the others via :focus-within", () => {
    const focused =
      /\.ingredients-table-wrapper \.p-treetable-tbody \.ingredients-table-editing:focus-within,\s*\.ingredients-table-wrapper \.p-treetable-tbody \.measurement-editor-root--open:focus-within,\s*\.ingredients-table-wrapper \.p-treetable-tbody \.ingredients-table-label-editor:focus-within\s*\{([\s\S]*?)\}/.exec(
        css,
      );
    expect(focused).not.toBeNull();
    expect(focused?.[1] ?? "").toMatch(/z-index:\s*20\b/);
  });
});

describe("LabelEditor.css — selected-labels/buttons layout precedence", () => {
  const css = readFileSync(
    resolve(dirname(fileURLToPath(import.meta.url)), "../LabelEditor.css"),
    "utf8",
  );

  it("lays out the value view and ↩/✔ buttons as a row ≤1000px without !important", () => {
    expect(css).toMatch(
      /\.ingredients-table-label-editor \.label-editor__value-container,\s*\.ingredients-table-label-editor \.ingredients-table-label-edit-buttons\s*\{\s*flex-direction:\s*row;\s*\}/,
    );
    // The old `column !important` force must be gone (it would block the <400px override).
    expect(css).not.toMatch(
      /label-editor__value-container\s*\{\s*flex-direction:\s*column\s*!important/,
    );
    expect(css).not.toMatch(
      /ingredients-table-label-edit-buttons\s*\{\s*flex-direction:\s*column\s*!important/,
    );
  });

  it("stacks them below 400px via a higher-specificity rule (no !important)", () => {
    const narrow = /@media\s*\(max-width:\s*400px\)\s*\{([\s\S]*?\})\s*\}/.exec(css);
    expect(narrow).not.toBeNull();
    const block = narrow?.[1] ?? "";
    // Doubled class = one specificity step above the ≤1000px rule.
    expect(block).toMatch(/\.label-editor__value-container\.label-editor__value-container/);
    expect(block).toMatch(
      /\.ingredients-table-label-edit-buttons\.ingredients-table-label-edit-buttons/,
    );
    expect(block).toMatch(/flex-direction:\s*column/);
    expect(block).not.toMatch(/!important/);
  });
});

describe("IngredientsTable — text filters", () => {
  it("filters by name", async () => {
    setup();
    await screen.findByText("Flour");
    await userEvent.type(screen.getByLabelText("Filter by name"), "Fl");
    expect(screen.getByText("Flour")).toBeInTheDocument();
    expect(screen.queryByText("Dairy")).not.toBeInTheDocument();
    expect(screen.queryByText("Cheese")).not.toBeInTheDocument();
  });

  it("shows empty state when filter matches nothing", async () => {
    setup();
    await screen.findByText("Flour");
    await userEvent.type(screen.getByLabelText("Filter by name"), "zzz");
    expect(screen.getByText("No ingredients match the current filter.")).toBeInTheDocument();
  });

  it("name filter matches child names and shows parent", async () => {
    setup();
    await screen.findByText("Dairy");
    await userEvent.type(screen.getByLabelText("Filter by name"), "Butter");
    expect(screen.getAllByText("Dairy").length).toBeGreaterThan(0);
    expect(screen.getByText("Butter")).toBeInTheDocument();
    expect(screen.queryByText("Flour")).not.toBeInTheDocument();
    expect(screen.queryByText("Cheese")).not.toBeInTheDocument();
  });

  it("parent column has no separate filter input", () => {
    setup();
    expect(screen.queryByLabelText("Filter by parent")).not.toBeInTheDocument();
  });
});

describe("IngredientsTable — multi-select filter (type)", () => {
  it("filters by measurement type via MultiSelectFilter", async () => {
    setup();
    await screen.findByText("Flour");
    const typeFilterInput = screen.getByLabelText("Filter by type");
    await userEvent.click(typeFilterInput);
    await userEvent.click(screen.getByRole("checkbox", { name: "weight" }));
    await userEvent.click(screen.getByRole("button", { name: "Accept filter" }));
    expect(screen.getByText("Cheese")).toBeInTheDocument();
    expect(screen.queryByText("Flour")).not.toBeInTheDocument();
  });
});

describe("IngredientsTable — multi-select filter (labels)", () => {
  it("filters by label and keeps matching child's parent", async () => {
    setup([DAIRY, BUTTER, FLOUR, CHEESE], [FAT_LABEL, SOLID_LABEL]);
    await screen.findByText("Flour");
    await userEvent.click(screen.getByLabelText("Filter by labels"));
    await userEvent.click(screen.getByRole("checkbox", { name: "fat" }));
    await userEvent.click(screen.getByRole("button", { name: "Accept filter" }));
    expect(screen.getByText("Butter")).toBeInTheDocument();
    expect(screen.getAllByText("Dairy").length).toBeGreaterThan(0);
    expect(screen.queryByText("Flour")).not.toBeInTheDocument();
    expect(screen.queryByText("Cheese")).not.toBeInTheDocument();
  });
});

describe("IngredientsTable — sorting", () => {
  it("sorts by name ascending on first click", async () => {
    setup([FLOUR, CHEESE]);
    await screen.findByText("Flour");
    await userEvent.click(screen.getByText("Name"));
    const rows = screen.getAllByRole("row").filter((r) => !r.closest("thead"));
    expect(rows[0]).toHaveTextContent("Cheese");
    expect(rows[1]).toHaveTextContent("Flour");
  });

  it("sorts by name descending on second click", async () => {
    setup([FLOUR, CHEESE]);
    await screen.findByText("Flour");
    await userEvent.click(screen.getByText("Name"));
    await userEvent.click(screen.getByText("Name"));
    const rows = screen.getAllByRole("row").filter((r) => !r.closest("thead"));
    expect(rows[0]).toHaveTextContent("Flour");
    expect(rows[1]).toHaveTextContent("Cheese");
  });
});

describe("IngredientsTable — editable cells", () => {
  it("single click on ingredient name selects the row (does not enter edit mode)", async () => {
    setup([FLOUR]);
    await screen.findByRole("button", { name: "Edit name for Flour" });
    await userEvent.click(screen.getByRole("button", { name: "Edit name for Flour" }));
    // Selection is debounced — not immediate, so a rapid second click can be
    // recognised as a double-click (edit) rather than two separate selections.
    expect(screen.queryByRole("textbox", { name: "Edit name for Flour" })).not.toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "Bulk actions" })).not.toBeInTheDocument();
    await waitFor(
      () => {
        expect(screen.getByRole("region", { name: "Bulk actions" })).toBeInTheDocument();
      },
      { timeout: 500 },
    );
    expect(screen.getByText("1 selected")).toBeInTheDocument();
  });

  it("double-clicking name cell enters edit mode", async () => {
    setup([FLOUR]);
    await screen.findByRole("button", { name: "Edit name for Flour" });
    await userEvent.dblClick(screen.getByRole("button", { name: "Edit name for Flour" }));
    const textbox = screen.getByRole("textbox", { name: "Edit name for Flour" });
    expect(textbox).toBeInTheDocument();
    const editArea = textbox.closest("[data-editing]") as HTMLElement;
    expect(within(editArea).getByRole("button", { name: "Confirm edit" })).toBeInTheDocument();
    expect(within(editArea).getByRole("button", { name: "Cancel edit" })).toBeInTheDocument();
  });

  it("confirms name edit on ✔︎ button click", async () => {
    setup([FLOUR]);
    await screen.findByRole("button", { name: "Edit name for Flour" });
    await userEvent.dblClick(screen.getByRole("button", { name: "Edit name for Flour" }));
    const input = screen.getByRole("textbox", { name: "Edit name for Flour" });
    await userEvent.clear(input);
    await userEvent.type(input, "Bread Flour");
    await userEvent.click(screen.getByRole("button", { name: "Confirm edit" }));
    expect(onRename).toHaveBeenCalledWith(FLOUR.id, "Bread Flour");
  });

  it("confirms name edit on Enter key", async () => {
    setup([FLOUR]);
    await screen.findByRole("button", { name: "Edit name for Flour" });
    await userEvent.dblClick(screen.getByRole("button", { name: "Edit name for Flour" }));
    const input = screen.getByRole("textbox", { name: "Edit name for Flour" });
    await userEvent.clear(input);
    await userEvent.type(input, "Rice Flour{Enter}");
    expect(onRename).toHaveBeenCalledWith(FLOUR.id, "Rice Flour");
  });

  it("cancels edit on ↩ button click without calling callback", async () => {
    setup([FLOUR]);
    await screen.findByRole("button", { name: "Edit name for Flour" });
    await userEvent.dblClick(screen.getByRole("button", { name: "Edit name for Flour" }));
    const input = screen.getByRole("textbox", { name: "Edit name for Flour" });
    const editArea = input.closest("[data-editing]") as HTMLElement;
    await userEvent.clear(input);
    await userEvent.type(input, "Changed");
    await userEvent.click(within(editArea).getByRole("button", { name: "Cancel edit" }));
    expect(onRename).not.toHaveBeenCalled();
    expect(screen.queryByRole("textbox", { name: "Edit name for Flour" })).not.toBeInTheDocument();
  });

  it("cancels edit on Escape key", async () => {
    setup([FLOUR]);
    await screen.findByRole("button", { name: "Edit name for Flour" });
    await userEvent.dblClick(screen.getByRole("button", { name: "Edit name for Flour" }));
    const input = screen.getByRole("textbox", { name: "Edit name for Flour" });
    await userEvent.type(input, "{Escape}");
    expect(onRename).not.toHaveBeenCalled();
  });

  it("calls onSetMeasurementValue when committing measurement edit", async () => {
    setup([FLOUR]);
    await screen.findByRole("button", { name: "Edit default measurement for Flour" });
    await userEvent.click(
      screen.getByRole("button", { name: "Edit default measurement for Flour" }),
    );
    await userEvent.click(screen.getByRole("button", { name: "Accept changes" }));
    expect(onSetMeasurementValue).toHaveBeenCalledWith(
      FLOUR.id,
      expect.objectContaining({ unit: "cup" }),
    );
  });

  it("calls onSetLabels when committing labels edit", async () => {
    setup([DAIRY]);
    await screen.findByRole("button", { name: "Edit labels for Dairy" });
    await userEvent.click(screen.getByRole("button", { name: "Edit labels for Dairy" }));
    const input = screen.getByRole("combobox", { name: "Edit labels for Dairy" });
    await userEvent.type(input, "baking");
    await userEvent.click(await screen.findByText(/Create "baking"/));
    await userEvent.click(screen.getByRole("button", { name: "Confirm edit" }));
    expect(onSetLabels).toHaveBeenCalledWith(DAIRY.id, ["baking"]);
  });

  it("opens the parent editor with its selector focused and its list open", async () => {
    setup([FLOUR, CHEESE]);
    await userEvent.click(await screen.findByRole("button", { name: "Edit parent for Flour" }));
    // One tap reaches the list, as it does for labels.
    const panel = await screen.findByTestId("tree-select-panel");
    expect(panel).toHaveAttribute("data-positioned", "true");
    expect(panel).toHaveClass("ingredient-selector-panel");
    expect(screen.getByRole("combobox", { name: "Edit parent for Flour" })).toHaveFocus();
  });

  it("cancels the parent editor on Escape, since focus is inside it", async () => {
    setup([FLOUR, CHEESE]);
    await userEvent.click(await screen.findByRole("button", { name: "Edit parent for Flour" }));
    await screen.findByTestId("tree-select-panel");
    await userEvent.keyboard("{Escape}");
    expect(
      screen.queryByRole("combobox", { name: "Edit parent for Flour" }),
    ).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Edit parent for Flour" })).toBeInTheDocument();
    expect(onSetParent).not.toHaveBeenCalled();
  });

  it("Enter key on ingredient name toggles selection", async () => {
    setup([FLOUR]);
    const nameBtn = await screen.findByRole("button", { name: "Edit name for Flour" });
    nameBtn.focus();
    await userEvent.keyboard("{Enter}");
    expect(screen.getByRole("region", { name: "Bulk actions" })).toBeInTheDocument();
    expect(screen.getByText("1 selected")).toBeInTheDocument();
  });

  it("Space key on ingredient name toggles selection", async () => {
    setup([FLOUR]);
    const nameBtn = await screen.findByRole("button", { name: "Edit name for Flour" });
    nameBtn.focus();
    await userEvent.keyboard(" ");
    expect(screen.getByRole("region", { name: "Bulk actions" })).toBeInTheDocument();
    expect(screen.getByText("1 selected")).toBeInTheDocument();
  });

  it("F2 key on ingredient name enters edit mode", async () => {
    setup([FLOUR]);
    const nameBtn = await screen.findByRole("button", { name: "Edit name for Flour" });
    nameBtn.focus();
    await userEvent.keyboard("{F2}");
    expect(screen.getByRole("textbox", { name: "Edit name for Flour" })).toBeInTheDocument();
  });

  it("clicking the row checkbox does not double-toggle selection", async () => {
    setup([FLOUR]);
    await screen.findByText("Flour");
    const flourRow = screen.getByText("Flour").closest("tr")!;
    const checkbox = within(flourRow).getAllByRole("checkbox")[0]!;
    await userEvent.click(checkbox);
    expect(screen.getByText("1 selected")).toBeInTheDocument();
  });

  it("clicking the Cancel edit button does not toggle selection", async () => {
    setup([FLOUR]);
    const nameBtn = await screen.findByRole("button", { name: "Edit name for Flour" });
    await userEvent.click(nameBtn);
    await waitFor(
      () => {
        expect(screen.getByText("1 selected")).toBeInTheDocument();
      },
      { timeout: 500 },
    );
    await userEvent.dblClick(nameBtn);
    const input = screen.getByRole("textbox", { name: "Edit name for Flour" });
    const editArea = input.closest("[data-editing]") as HTMLElement;
    await userEvent.click(within(editArea).getByRole("button", { name: "Cancel edit" }));
    expect(screen.getByText("1 selected")).toBeInTheDocument();
  });
});

describe("IngredientsTable — row selection", () => {
  it("renders a select-all checkbox provided by PrimeReact", () => {
    setup([FLOUR, CHEESE]);
    const checkboxes = screen.getAllByRole("checkbox");
    expect(checkboxes.length).toBeGreaterThan(0);
  });

  it("selecting a row shows the bulk action bar", async () => {
    setup([FLOUR]);
    await screen.findByText("Flour");
    const checkboxes = screen.getAllByRole("checkbox");
    await userEvent.click(checkboxes[checkboxes.length - 1]!);
    expect(screen.getByRole("region", { name: "Bulk actions" })).toBeInTheDocument();
    expect(screen.getByText("1 selected")).toBeInTheDocument();
  });

  it("deselecting all rows hides the bulk action bar", async () => {
    setup([FLOUR]);
    await screen.findByText("Flour");
    const checkboxes = screen.getAllByRole("checkbox");
    const rowCheckbox = checkboxes[checkboxes.length - 1]!;
    await userEvent.click(rowCheckbox);
    expect(screen.getByRole("region", { name: "Bulk actions" })).toBeInTheDocument();
    await userEvent.click(rowCheckbox);
    expect(screen.queryByRole("region", { name: "Bulk actions" })).not.toBeInTheDocument();
  });

  it("Clear button deselects all", async () => {
    setup([FLOUR]);
    await screen.findByText("Flour");
    const checkboxes = screen.getAllByRole("checkbox");
    await userEvent.click(checkboxes[checkboxes.length - 1]!);
    await userEvent.click(screen.getByRole("button", { name: "Clear" }));
    expect(screen.queryByRole("region", { name: "Bulk actions" })).not.toBeInTheDocument();
  });
});

describe("IngredientsTable — bulk actions", () => {
  async function selectFlour() {
    setup([FLOUR, CHEESE]);
    await screen.findByText("Flour");
    // Find the Flour row and click its checkbox
    const flourRow = screen.getByText("Flour").closest("tr")!;
    await userEvent.click(within(flourRow).getAllByRole("checkbox")[0]!);
  }

  it("shows visible labels captioning each bulk editor (no placeholder)", async () => {
    await selectFlour();
    const bulkBar = screen.getByRole("region", { name: "Bulk actions" });
    expect(within(bulkBar).getByText("Labels to add")).toBeInTheDocument();
    expect(within(bulkBar).getByText("Labels to remove")).toBeInTheDocument();
    expect(within(bulkBar).getByText("Set default measurement")).toBeInTheDocument();
    expect(within(bulkBar).getByText("Set parent")).toBeInTheDocument();
  });

  it("leaves the bulk parent selector closed until it is opened", async () => {
    await selectFlour();
    expect(screen.getByRole("combobox", { name: "Bulk parent" })).not.toHaveFocus();
    expect(screen.queryByTestId("tree-select-panel")).not.toBeInTheDocument();
  });

  it("marks the measurement and parent editors as horizontally-arranged (--inline)", async () => {
    await selectFlour();
    const bulkBar = screen.getByRole("region", { name: "Bulk actions" });
    expect(
      within(bulkBar)
        .getByText("Set default measurement")
        .closest(".ingredients-table-bulk-action"),
    ).toHaveClass("ingredients-table-bulk-action--inline");
    expect(
      within(bulkBar).getByText("Set parent").closest(".ingredients-table-bulk-action"),
    ).toHaveClass("ingredients-table-bulk-action--inline");
  });

  it("folds the add/remove label editors until their ⌄ toggle is pressed", async () => {
    await selectFlour();
    // Folded by default: no combobox rendered.
    expect(screen.queryByRole("combobox", { name: "Labels to add" })).not.toBeInTheDocument();
    // Expand.
    await userEvent.click(screen.getByRole("button", { name: "Show labels to add" }));
    expect(screen.getByRole("combobox", { name: "Labels to add" })).toBeInTheDocument();
    // Collapse again.
    await userEvent.click(screen.getByRole("button", { name: "Hide labels to add" }));
    expect(screen.queryByRole("combobox", { name: "Labels to add" })).not.toBeInTheDocument();
  });

  it("calls onAddLabels with selected ids and created labels", async () => {
    await selectFlour();
    await userEvent.click(screen.getByRole("button", { name: "Show labels to add" }));
    await userEvent.type(screen.getByRole("combobox", { name: "Labels to add" }), "organic");
    await userEvent.click(await screen.findByText(/Create "organic"/));
    await userEvent.type(screen.getByRole("combobox", { name: "Labels to add" }), "fresh");
    await userEvent.click(await screen.findByText(/Create "fresh"/));
    await userEvent.click(screen.getByRole("button", { name: "Apply add labels" }));
    expect(onAddLabels).toHaveBeenCalledWith([FLOUR.id], ["organic", "fresh"]);
  });

  it("calls onRemoveLabels with selected ids and created labels", async () => {
    await selectFlour();
    await userEvent.click(screen.getByRole("button", { name: "Show labels to remove" }));
    await userEvent.type(screen.getByRole("combobox", { name: "Labels to remove" }), "baking");
    await userEvent.click(await screen.findByText(/Create "baking"/));
    await userEvent.click(screen.getByRole("button", { name: "Apply remove labels" }));
    expect(onRemoveLabels).toHaveBeenCalledWith([FLOUR.id], ["baking"]);
  });

  it("calls onBulkSetMeasurementValue when measurement is committed", async () => {
    await selectFlour();
    await userEvent.click(screen.getByRole("button", { name: "Edit measurement" }));
    await userEvent.click(screen.getByRole("button", { name: "Accept changes" }));
    expect(onBulkSetMeasurementValue).toHaveBeenCalledWith(
      [FLOUR.id],
      expect.objectContaining({ unit: "cup" }),
    );
  });

  it("calls onBulkSetParent when a parent is selected and accepted", async () => {
    await selectFlour();
    await userEvent.selectOptions(screen.getByRole("combobox", { name: "Bulk parent" }), CHEESE.id);
    await userEvent.click(screen.getByRole("button", { name: "Accept parent change" }));
    expect(onBulkSetParent).toHaveBeenCalledWith([FLOUR.id], CHEESE.id);
  });

  it("calls onBulkSetParent with undefined when accepted with no parent selected", async () => {
    await selectFlour();
    await userEvent.click(screen.getByRole("button", { name: "Accept parent change" }));
    expect(onBulkSetParent).toHaveBeenCalledWith([FLOUR.id], undefined);
  });

  it("Add labels Apply button is disabled when no labels selected", async () => {
    await selectFlour();
    await userEvent.click(screen.getByRole("button", { name: "Show labels to add" }));
    expect(screen.getByRole("button", { name: "Apply add labels" })).toBeDisabled();
  });
});

describe("IngredientsTable — external label filter", () => {
  function setupWithFilter(filter: {
    label_ids: readonly KitchenwareLabelId[];
    mode: "all" | "any";
  }) {
    return render(
      <IngredientsTable
        ingredients={[DAIRY, BUTTER, FLOUR, CHEESE]}
        labels={[FAT_LABEL, SOLID_LABEL]}
        external_label_filter={filter}
        onRename={onRename}
        onSetMeasurementValue={onSetMeasurementValue}
        onSetLabels={onSetLabels}
        onSetParent={onSetParent}
        onAddLabels={onAddLabels}
        onRemoveLabels={onRemoveLabels}
        onBulkSetMeasurementValue={onBulkSetMeasurementValue}
        onBulkSetParent={onBulkSetParent}
      />,
    );
  }

  it("mode=any shows ingredients matching any of the given label ids", async () => {
    setupWithFilter({ label_ids: [FAT_LABEL.id], mode: "any" });
    // BUTTER has fat label; DAIRY is parent (shown via lenient), FLOUR has no fat label
    expect(await screen.findByText("Butter")).toBeInTheDocument();
    expect(screen.queryByText("Flour")).not.toBeInTheDocument();
  });

  it("mode=all shows only ingredients matching all of the given label ids", async () => {
    setupWithFilter({ label_ids: [FAT_LABEL.id, SOLID_LABEL.id], mode: "all" });
    // BUTTER has both fat+solid; CHEESE has only solid
    expect(await screen.findByText("Butter")).toBeInTheDocument();
    expect(screen.queryByText("Cheese")).not.toBeInTheDocument();
    expect(screen.queryByText("Flour")).not.toBeInTheDocument();
  });
});

describe("IngredientsTable — select all", () => {
  it("renders the Select all button", () => {
    setup([FLOUR, CHEESE]);
    expect(screen.getByRole("button", { name: "Select all" })).toBeInTheDocument();
  });

  it("clicking Select all selects all rows when no filter is active", async () => {
    setup([FLOUR, CHEESE]);
    await screen.findByText("Flour");
    await userEvent.click(screen.getByRole("button", { name: "Select all" }));
    expect(screen.getByRole("region", { name: "Bulk actions" })).toBeInTheDocument();
    expect(screen.getByText("2 selected")).toBeInTheDocument();
  });

  it("clicking Select all after name filter selects only visible rows", async () => {
    setup([FLOUR, CHEESE]);
    await screen.findByText("Flour");
    await userEvent.type(screen.getByLabelText("Filter by name"), "Fl");
    await userEvent.click(screen.getByRole("button", { name: "Select all" }));
    expect(screen.getByText("1 selected")).toBeInTheDocument();
  });

  it("Clear selection button deselects all rows", async () => {
    setup([FLOUR, CHEESE]);
    await screen.findByText("Flour");
    await userEvent.click(screen.getByRole("button", { name: "Select all" }));
    expect(screen.getByRole("button", { name: "Clear selection" })).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Clear selection" }));
    expect(screen.queryByRole("region", { name: "Bulk actions" })).not.toBeInTheDocument();
  });
});

describe("IngredientsTable — name uniqueness", () => {
  const TAKEN = 'An ingredient named "Butter" already exists';

  /** Renders the table with a name check that refuses "Butter" for anything but Butter itself. */
  function setupChecked(extra: { duplicateIds?: ReadonlySet<IngredientId> } = {}) {
    const nameError = vi.fn((id: IngredientId, name: string) =>
      name.toLowerCase() === "butter" && id !== BUTTER.id ? TAKEN : undefined,
    );
    render(
      <IngredientsTable
        ingredients={[FLOUR, BUTTER]}
        labels={[]}
        nameError={nameError}
        {...extra}
        onRename={onRename}
        onSetMeasurementValue={onSetMeasurementValue}
        onSetLabels={onSetLabels}
        onSetParent={onSetParent}
        onAddLabels={onAddLabels}
        onRemoveLabels={onRemoveLabels}
        onBulkSetMeasurementValue={onBulkSetMeasurementValue}
        onBulkSetParent={onBulkSetParent}
      />,
    );
    return nameError;
  }

  async function startRenamingFlour() {
    await screen.findByRole("button", { name: "Edit name for Flour" });
    await userEvent.dblClick(screen.getByRole("button", { name: "Edit name for Flour" }));
    const input = screen.getByRole("textbox", { name: "Edit name for Flour" });
    await userEvent.clear(input);
    return input;
  }

  it("shows the message and marks the field invalid while the name is taken", async () => {
    setupChecked();
    const input = await startRenamingFlour();
    await userEvent.type(input, "Butter");
    expect(screen.getByRole("alert")).toHaveTextContent(TAKEN);
    expect(input).toBeInvalid();
    expect(input).toHaveClass("field-input--error");
  });

  it("does not rename on ✔︎ while the name is taken, and keeps the editor open", async () => {
    setupChecked();
    const input = await startRenamingFlour();
    await userEvent.type(input, "butter");
    await userEvent.click(screen.getByRole("button", { name: "Confirm edit" }));
    expect(onRename).not.toHaveBeenCalled();
    expect(screen.getByRole("textbox", { name: "Edit name for Flour" })).toBeInTheDocument();
  });

  it("does not rename on Enter while the name is taken", async () => {
    setupChecked();
    const input = await startRenamingFlour();
    await userEvent.type(input, "Butter{Enter}");
    expect(onRename).not.toHaveBeenCalled();
    expect(screen.getByRole("alert")).toBeInTheDocument();
  });

  it("clears the message and renames once the name is free", async () => {
    setupChecked();
    const input = await startRenamingFlour();
    await userEvent.type(input, "Butter");
    expect(screen.getByRole("alert")).toBeInTheDocument();

    await userEvent.type(input, " Flour{Enter}");
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(onRename).toHaveBeenCalledWith(FLOUR.id, "Butter Flour");
  });

  it("asks about this ingredient's own id, so it can take another spelling of its own name", async () => {
    const nameError = setupChecked();
    await screen.findByRole("button", { name: "Edit name for Butter" });
    await userEvent.dblClick(screen.getByRole("button", { name: "Edit name for Butter" }));
    const input = screen.getByRole("textbox", { name: "Edit name for Butter" });
    await userEvent.clear(input);
    await userEvent.type(input, "butter{Enter}");
    expect(nameError).toHaveBeenCalledWith(BUTTER.id, "butter");
    expect(onRename).toHaveBeenCalledWith(BUTTER.id, "butter");
  });

  it("shows no message for a blank name", async () => {
    setupChecked();
    await startRenamingFlour();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("flags ingredients that share a name with another", async () => {
    setupChecked({ duplicateIds: new Set([BUTTER.id]) });
    await screen.findByRole("button", { name: "Edit name for Butter" });
    expect(screen.getAllByText("duplicate name")).toHaveLength(1);
    const row = screen.getByRole("button", { name: "Edit name for Butter" }).closest("tr");
    expect(row).not.toBeNull();
    if (row !== null) expect(within(row).getByText("duplicate name")).toBeInTheDocument();
  });

  it("flags nothing when there are no duplicates", async () => {
    setupChecked();
    await screen.findByRole("button", { name: "Edit name for Butter" });
    expect(screen.queryByText("duplicate name")).not.toBeInTheDocument();
  });
});

describe("IngredientsTable — export", () => {
  function setupExport(withExport: boolean) {
    const onExport = vi.fn();
    render(
      <IngredientsTable
        ingredients={[FLOUR, BUTTER]}
        labels={[]}
        {...(withExport && { onExport })}
        onRename={onRename}
        onSetMeasurementValue={onSetMeasurementValue}
        onSetLabels={onSetLabels}
        onSetParent={onSetParent}
        onAddLabels={onAddLabels}
        onRemoveLabels={onRemoveLabels}
        onBulkSetMeasurementValue={onBulkSetMeasurementValue}
        onBulkSetParent={onBulkSetParent}
      />,
    );
    return onExport;
  }

  async function selectRow(name: string) {
    const nameCell = await screen.findByRole("button", { name: `Edit name for ${name}` });
    await userEvent.click(within(nameCell.closest("tr")!).getAllByRole("checkbox")[0]!);
  }

  it("offers to export once something is selected, and exports exactly the selection", async () => {
    const onExport = setupExport(true);
    await selectRow("Flour");
    await userEvent.click(screen.getByRole("button", { name: "Export selected ingredients" }));
    expect(onExport).toHaveBeenCalledWith([FLOUR.id]);
  });

  it("exports every selected row", async () => {
    const onExport = setupExport(true);
    await selectRow("Flour");
    await selectRow("Butter");
    await userEvent.click(screen.getByRole("button", { name: "Export selected ingredients" }));
    expect(onExport).toHaveBeenCalledWith(expect.arrayContaining([FLOUR.id, BUTTER.id]));
    expect(onExport.mock.calls[0]?.[0]).toHaveLength(2);
  });

  it("offers nothing to export while nothing is selected", async () => {
    setupExport(true);
    await screen.findByText("Flour");
    expect(
      screen.queryByRole("button", { name: "Export selected ingredients" }),
    ).not.toBeInTheDocument();
  });

  it("has no export button when it is not given a way to export", async () => {
    setupExport(false);
    await selectRow("Flour");
    expect(
      screen.queryByRole("button", { name: "Export selected ingredients" }),
    ).not.toBeInTheDocument();
  });
});

describe("IngredientsTable — bulk delete", () => {
  const onDelete = vi.fn();

  async function select(...names: string[]) {
    for (const name of names) {
      const row = (await screen.findByRole("button", { name: `Edit name for ${name}` })).closest(
        "tr",
      )!;
      await userEvent.click(within(row).getAllByRole("checkbox")[0]!);
    }
  }

  it("offers no Delete button unless onDelete is given", async () => {
    setup([FLOUR, CHEESE]);
    await select("Flour");
    expect(screen.queryByRole("button", { name: "Delete selected ingredients" })).toBeNull();
  });

  it("asks for confirmation and deletes nothing until it is given", async () => {
    setup([FLOUR, CHEESE], [], { onDelete });
    await select("Flour", "Cheese");
    await userEvent.click(screen.getByRole("button", { name: "Delete selected ingredients" }));

    expect(screen.getByRole("dialog", { name: "Confirm delete ingredients" })).toBeInTheDocument();
    expect(screen.getByText("Delete 2 ingredients?")).toBeInTheDocument();
    expect(onDelete).not.toHaveBeenCalled();
  });

  it("deletes the selected ingredients on confirm, then clears the selection", async () => {
    setup([FLOUR, CHEESE], [], { onDelete });
    await select("Flour", "Cheese");
    await userEvent.click(screen.getByRole("button", { name: "Delete selected ingredients" }));
    await userEvent.click(screen.getByRole("button", { name: "Confirm delete" }));

    expect(onDelete).toHaveBeenCalledOnce();
    expect([...(onDelete.mock.calls[0]?.[0] ?? [])].sort()).toEqual([CHEESE.id, FLOUR.id].sort());
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "Bulk actions" })).not.toBeInTheDocument();
  });

  it("deletes nothing on cancel and returns focus to the Delete button", async () => {
    setup([FLOUR, CHEESE], [], { onDelete });
    await select("Flour");
    const deleteButton = screen.getByRole("button", { name: "Delete selected ingredients" });
    await userEvent.click(deleteButton);
    await userEvent.click(screen.getByRole("button", { name: "Cancel delete" }));

    expect(onDelete).not.toHaveBeenCalled();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(deleteButton).toHaveFocus();
    expect(screen.getByText("1 selected")).toBeInTheDocument();
  });

  it("lists the recipes that use the selected ingredients", async () => {
    const recipesUsing = vi.fn(() => ["Bread", "Pancakes"]);
    setup([FLOUR, CHEESE], [], { onDelete, recipesUsing });
    await select("Flour");
    await userEvent.click(screen.getByRole("button", { name: "Delete selected ingredients" }));

    expect(recipesUsing).toHaveBeenLastCalledWith([FLOUR.id]);
    const dialog = screen.getByRole("dialog");
    expect(within(dialog).getByText(/2 recipes use this ingredient/)).toBeInTheDocument();
    expect(within(dialog).getByText("Bread")).toBeInTheDocument();
    expect(within(dialog).getByText("Pancakes")).toBeInTheDocument();
  });

  it("says when no recipe uses them", async () => {
    setup([FLOUR, CHEESE], [], { onDelete, recipesUsing: () => [] });
    await select("Flour");
    await userEvent.click(screen.getByRole("button", { name: "Delete selected ingredients" }));
    expect(screen.getByText("No recipes use these ingredients.")).toBeInTheDocument();
  });

  it("says that ingredients nested under a deleted one move up", async () => {
    // A label filter can hide a parent's children, so they are not ticked with it.
    const bakingDairy = {
      ...DAIRY,
      labels: new Set([fixedId(KitchenwareLabelId, "bak")]),
    } as const satisfies Ingredient;
    setup([bakingDairy, BUTTER], [], {
      onDelete,
      external_label_filter: { label_ids: [fixedId(KitchenwareLabelId, "bak")], mode: "any" },
    });
    await select("Dairy");
    await userEvent.click(screen.getByRole("button", { name: "Delete selected ingredients" }));
    expect(screen.getByText(/1 ingredient nested under it moves up/)).toBeInTheDocument();
  });

  it("closes the dialog on Escape without deleting", async () => {
    setup([FLOUR, CHEESE], [], { onDelete });
    await select("Flour");
    await userEvent.click(screen.getByRole("button", { name: "Delete selected ingredients" }));
    await userEvent.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(onDelete).not.toHaveBeenCalled();
  });
});

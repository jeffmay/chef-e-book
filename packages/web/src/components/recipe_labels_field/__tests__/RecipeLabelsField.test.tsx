import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";
import { RecipeLabelsField } from "../RecipeLabelsField.tsx";

const ALL = ["category:dinner", "category:lunch", "cuisine:chinese"];

function Harness({
  initial = [],
  onChange,
}: {
  initial?: string[];
  onChange?: (names: string[]) => void;
}) {
  const [value, setValue] = useState<string[]>(initial);
  return (
    <RecipeLabelsField
      value={value}
      allLabelNames={ALL}
      onChange={(names) => {
        setValue(names);
        onChange?.(names);
      }}
    />
  );
}

describe("RecipeLabelsField", () => {
  it("shows the labels on the recipe, sorted so a key's values sit together", () => {
    render(<Harness initial={["cuisine:chinese", "category:lunch", "category:dinner"]} />);
    const chips = Array.from(document.querySelectorAll(".label-editor__multi-value__label")).map(
      (el) => el.textContent,
    );
    expect(chips).toEqual(["category:dinner", "category:lunch", "cuisine:chinese"]);
  });

  it("adds an existing label, and a second value for the same key", async () => {
    const onChange = vi.fn();
    const user = userEvent.setup();
    render(<Harness initial={["category:dinner"]} onChange={onChange} />);
    await user.click(screen.getByRole("combobox", { name: "Recipe labels" }));
    await user.click(await screen.findByText("category:lunch"));
    expect(onChange).toHaveBeenLastCalledWith(["category:dinner", "category:lunch"]);
  });

  it("creates a new key:value label in canonical form", async () => {
    const onChange = vi.fn();
    const user = userEvent.setup();
    render(<Harness onChange={onChange} />);
    await user.type(screen.getByRole("combobox", { name: "Recipe labels" }), "Country: Brazil");
    await user.click(await screen.findByText(/Create/));
    expect(onChange).toHaveBeenLastCalledWith(["country:brazil"]);
  });

  it("refuses a new name that is not key:value", async () => {
    const onChange = vi.fn();
    const user = userEvent.setup();
    render(<Harness onChange={onChange} />);
    await user.type(screen.getByRole("combobox", { name: "Recipe labels" }), "dairy");
    expect(screen.queryByText(/Create/)).not.toBeInTheDocument();
    await user.keyboard("{Enter}");
    expect(onChange).not.toHaveBeenCalled();
  });

  it("removes a label", async () => {
    const onChange = vi.fn();
    const user = userEvent.setup();
    render(<Harness initial={["category:dinner", "cuisine:chinese"]} onChange={onChange} />);
    await user.click(screen.getAllByRole("button", { name: /Remove/ })[0]!);
    expect(onChange).toHaveBeenLastCalledWith(["cuisine:chinese"]);
  });

  it("explains key:value on request", async () => {
    const user = userEvent.setup();
    render(<Harness />);
    await user.click(screen.getByRole("button", { name: "What are recipe labels?" }));
    expect(screen.getByRole("note")).toHaveTextContent("key:value");
  });
});

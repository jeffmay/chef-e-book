import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { ExpandCollapseAllButton } from "../ExpandCollapseAllButton.tsx";

function carets(): string[] {
  const svg = screen.getByRole("button").querySelector("svg");
  if (svg === null) throw new Error("expected the button to hold an svg icon");
  return Array.from(svg.querySelectorAll("polyline")).map((p) => p.getAttribute("points") ?? "");
}

describe("ExpandCollapseAllButton", () => {
  it("is named by its label", () => {
    render(
      <ExpandCollapseAllButton
        action="collapse_all"
        label="Collapse all below"
        onClick={vi.fn()}
      />,
    );
    expect(screen.getByRole("button", { name: "Collapse all below" })).toBeInTheDocument();
  });

  it("calls onClick when pressed", async () => {
    const onClick = vi.fn();
    render(
      <ExpandCollapseAllButton action="expand_all" label="Expand all below" onClick={onClick} />,
    );
    await userEvent.click(screen.getByRole("button"));
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it("points the carets toward each other to collapse", () => {
    render(<ExpandCollapseAllButton action="collapse_all" label="Collapse" onClick={vi.fn()} />);
    // Top caret points down (apex below its ends), bottom caret points up.
    expect(carets()).toEqual(["6,5 12,10 18,5", "6,19 12,14 18,19"]);
    expect(screen.getByRole("button")).toHaveClass("expand-collapse-all-button--collapse");
  });

  it("points the carets away from each other to expand", () => {
    render(<ExpandCollapseAllButton action="expand_all" label="Expand" onClick={vi.fn()} />);
    // Top caret points up, bottom caret points down.
    expect(carets()).toEqual(["6,10 12,5 18,10", "6,14 12,19 18,14"]);
    expect(screen.getByRole("button")).toHaveClass("expand-collapse-all-button--expand");
  });

  it("hides the icon from assistive technology", () => {
    render(<ExpandCollapseAllButton action="collapse_all" label="Collapse" onClick={vi.fn()} />);
    expect(screen.getByRole("button").querySelector("svg")).toHaveAttribute("aria-hidden", "true");
  });
});

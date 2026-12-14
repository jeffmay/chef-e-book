import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { LicensedBadge } from "../LicensedBadge.tsx";

describe("LicensedBadge", () => {
  it("reads AI, and says whose license it is", () => {
    render(<LicensedBadge who="Ada" />);

    const badge = screen.getByTitle("Ada has a Server AI license");
    expect(badge).toHaveTextContent("AI");
    expect(badge).toHaveAccessibleName("Ada has a Server AI license");
  });

  it("speaks to the user when it names nobody", () => {
    render(<LicensedBadge />);

    expect(screen.getByTitle("You have a Server AI license")).toHaveClass("licensed-badge");
  });
});

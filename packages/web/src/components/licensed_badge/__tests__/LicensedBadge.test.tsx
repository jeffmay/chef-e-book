import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { LicensedBadge } from "../LicensedBadge.tsx";

describe("LicensedBadge", () => {
  it("shows ⚡️, and explains it on hover", () => {
    render(<LicensedBadge />);

    const badge = screen.getByTitle("Server powered! (can use AI features)");
    expect(badge).toHaveTextContent("⚡️");
    expect(badge).toHaveClass("licensed-badge");
  });

  it("has the same explanation as its accessible name", () => {
    render(<LicensedBadge />);

    expect(screen.getByRole("img")).toHaveAccessibleName("Server powered! (can use AI features)");
  });
});

import { render, screen, fireEvent } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, it, expect, vi } from "vitest";
import { UserMenu } from "../UserMenu.tsx";

function renderMenu(onProfile = vi.fn()) {
  return render(
    <>
      <UserMenu userName="Alice" onProfile={onProfile} />
      <button>Outside</button>
    </>,
  );
}

describe("UserMenu", () => {
  it("renders the user name in the trigger", () => {
    render(<UserMenu userName="Alice" onProfile={vi.fn()} />);
    expect(screen.getByLabelText("User menu for Alice")).toBeInTheDocument();
    expect(screen.getByText(/Alice/)).toBeInTheDocument();
  });

  it("shows Profile settings button when opened", async () => {
    render(<UserMenu userName="Alice" onProfile={vi.fn()} />);
    await userEvent.click(screen.getByLabelText("User menu for Alice"));
    expect(screen.getByRole("menuitem", { name: "Profile settings" })).toBeInTheDocument();
  });

  it("offers Switch user only when it can, and calls it", async () => {
    const { unmount } = render(<UserMenu userName="Alice" onProfile={vi.fn()} />);
    await userEvent.click(screen.getByLabelText("User menu for Alice"));
    expect(screen.queryByRole("menuitem", { name: "Switch user" })).not.toBeInTheDocument();
    unmount();

    const onSwitchUser = vi.fn();
    render(<UserMenu userName="Alice" onProfile={vi.fn()} onSwitchUser={onSwitchUser} />);
    await userEvent.click(screen.getByLabelText("User menu for Alice"));
    await userEvent.click(screen.getByRole("menuitem", { name: "Switch user" }));
    expect(onSwitchUser).toHaveBeenCalledOnce();
    expect(screen.getByLabelText("User menu for Alice").closest("details")).not.toHaveAttribute(
      "open",
    );
  });

  it("calls onProfile when Profile settings is clicked", async () => {
    const onProfile = vi.fn();
    render(<UserMenu userName="Alice" onProfile={onProfile} />);
    await userEvent.click(screen.getByLabelText("User menu for Alice"));
    await userEvent.click(screen.getByRole("menuitem", { name: "Profile settings" }));
    expect(onProfile).toHaveBeenCalledOnce();
  });

  it("closes the menu when focus moves to an element outside the menu", async () => {
    renderMenu();
    const trigger = screen.getByLabelText("User menu for Alice");
    await userEvent.click(trigger);
    const details = trigger.closest("details");
    expect(details?.hasAttribute("open")).toBe(true);
    const outside = screen.getByRole("button", { name: "Outside" });
    if (!details) throw new Error("No details element");
    fireEvent.focusOut(trigger, { relatedTarget: outside });
    expect(details.hasAttribute("open")).toBe(false);
  });
});

describe("UserMenu's licensed badge", () => {
  it("shows the ⚡️ badge for a licensed user, and says so", () => {
    render(<UserMenu userName="Alice" licensed onProfile={vi.fn()} />);

    expect(screen.getByTitle("Server powered! (can use AI features)")).toHaveTextContent("⚡️");
    expect(
      screen.getByLabelText("User menu for Alice, who has a Server AI license"),
    ).toBeInTheDocument();
  });

  it("shows no badge otherwise", () => {
    render(<UserMenu userName="Alice" onProfile={vi.fn()} />);

    expect(screen.queryByTitle(/Server AI license/)).not.toBeInTheDocument();
  });
});

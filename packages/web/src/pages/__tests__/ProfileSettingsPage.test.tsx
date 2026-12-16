import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { ProfileSettingsPage } from "../ProfileSettingsPage.tsx";

function renderPage(overrides: Partial<Parameters<typeof ProfileSettingsPage>[0]> = {}) {
  const props = {
    currentName: "Alice",
    hasShortPassword: false,
    onRename: vi.fn().mockResolvedValue(undefined),
    onSetShortPassword: vi.fn().mockResolvedValue(undefined),
    onDone: vi.fn(),
    ...overrides,
  };
  render(<ProfileSettingsPage {...props} />);
  return props;
}

describe("ProfileSettingsPage — name", () => {
  it("renders the current name, with Save disabled until it changes", async () => {
    renderPage();
    expect(screen.getByLabelText("Your name")).toHaveValue("Alice");
    expect(screen.getByRole("button", { name: "Save name" })).toBeDisabled();
    await userEvent.clear(screen.getByLabelText("Your name"));
    expect(screen.getByRole("button", { name: "Save name" })).toBeDisabled();
  });

  it("renames with the trimmed name and says so", async () => {
    const { onRename } = renderPage();
    const input = screen.getByLabelText("Your name");
    await userEvent.clear(input);
    await userEvent.type(input, "  Bob  ");
    await userEvent.click(screen.getByRole("button", { name: "Save name" }));
    expect(onRename).toHaveBeenCalledWith("Bob");
    expect(await screen.findByText("Name saved.")).toBeInTheDocument();
  });

  it("shows why renaming failed", async () => {
    renderPage({ onRename: vi.fn().mockRejectedValue(new Error("no key")) });
    await userEvent.type(screen.getByLabelText("Your name"), "!");
    await userEvent.click(screen.getByRole("button", { name: "Save name" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Could not rename: no key");
  });

  it("leaves with Done", async () => {
    const { onDone } = renderPage();
    await userEvent.click(screen.getByRole("button", { name: "Done" }));
    expect(onDone).toHaveBeenCalledOnce();
  });
});

describe("ProfileSettingsPage — short password", () => {
  it("sets a first short password without asking for a current one", async () => {
    const { onSetShortPassword } = renderPage();
    expect(screen.queryByLabelText("Current short password")).not.toBeInTheDocument();
    await userEvent.type(screen.getByLabelText("New short password"), "2468");
    await userEvent.type(screen.getByLabelText("Repeat the new short password"), "2468");
    await userEvent.click(screen.getByRole("button", { name: "Set short password" }));
    expect(onSetShortPassword).toHaveBeenCalledWith(undefined, "2468", expect.any(AbortSignal));
    expect(await screen.findByText("Short password saved.")).toBeInTheDocument();
    expect(screen.getByLabelText("New short password")).toHaveValue("");
  });

  it("asks for the current one to change it, and shows a refusal", async () => {
    const { onSetShortPassword } = renderPage({
      hasShortPassword: true,
      onSetShortPassword: vi
        .fn()
        .mockRejectedValue(new Error("The current short password is not right.")),
    });
    await userEvent.click(screen.getByRole("button", { name: "Change short password" }));
    expect(screen.getByText("Enter your current short password.")).toBeInTheDocument();
    expect(onSetShortPassword).not.toHaveBeenCalled();

    await userEvent.type(screen.getByLabelText("Current short password"), "0000");
    await userEvent.type(screen.getByLabelText("New short password"), "2468");
    await userEvent.type(screen.getByLabelText("Repeat the new short password"), "2468");
    await userEvent.click(screen.getByRole("button", { name: "Change short password" }));
    expect(onSetShortPassword).toHaveBeenCalledWith("0000", "2468", expect.any(AbortSignal));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "The current short password is not right.",
    );
  });

  it("checks the new short password's length and that both match", async () => {
    const { onSetShortPassword } = renderPage();
    await userEvent.type(screen.getByLabelText("New short password"), "12");
    await userEvent.type(screen.getByLabelText("Repeat the new short password"), "13");
    await userEvent.click(screen.getByRole("button", { name: "Set short password" }));
    expect(screen.getByText("Use at least 4 characters.")).toBeInTheDocument();
    expect(screen.getByText("The two short passwords are not the same.")).toBeInTheDocument();
    expect(onSetShortPassword).not.toHaveBeenCalled();
  });
});

describe("ProfileSettingsPage — loading", () => {
  it("shows neither form until the account has loaded", () => {
    renderPage({ loading: true, hasShortPassword: true });
    expect(screen.getByRole("status")).toHaveTextContent("Loading your account…");
    expect(screen.queryByLabelText("Your name")).toBeNull();
    expect(screen.queryByLabelText("Current short password")).toBeNull();
    expect(screen.queryByRole("button", { name: "Save name" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Change short password" })).toBeNull();
    expect(screen.getByRole("button", { name: "Done" })).toBeInTheDocument();
  });
});

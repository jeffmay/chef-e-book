import { DeviceId, fixedId, UserId } from "@recipe-book/shared";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import type { UserRegistryEntry } from "../../storage/userRegistry.ts";
import { SelectUserPage } from "../SelectUserPage.tsx";

function user(id: string, name: string, hasShortPassword = false): UserRegistryEntry {
  return {
    id: fixedId(UserId, id),
    name,
    device_id: fixedId(DeviceId, `dev-${id}`),
    has_short_password: hasShortPassword,
    created_at: 1,
    last_used_at: 1,
  };
}

const ada = user("ada", "Ada");
const bob = user("bob", "Bob", true);

function renderPage(overrides: Partial<Parameters<typeof SelectUserPage>[0]> = {}) {
  const props = {
    users: [ada, bob],
    onUnlock: vi.fn().mockResolvedValue({ status: "unlocked" }),
    onCreate: vi.fn().mockResolvedValue(undefined),
    ...overrides,
  };
  render(<SelectUserPage {...props} />);
  return props;
}

describe("SelectUserPage", () => {
  it("lists the users on the device, marking those with a short password", () => {
    renderPage();
    expect(screen.getByRole("button", { name: "Continue as Ada" })).toHaveTextContent("Ada");
    expect(screen.getByRole("button", { name: "Continue as Bob" })).toHaveTextContent("Bob 🔒︎");
  });

  it("marks a user who has a Server AI license", () => {
    renderPage({ users: [{ ...ada, licensed: true }, bob] });

    expect(screen.getByTitle("Server powered! (can use AI features)")).toHaveTextContent("⚡️");
    expect(
      screen.getByRole("button", { name: "Continue as Ada, who has a Server AI license" }),
    ).toBeInTheDocument();
    expect(screen.queryAllByTitle("Server powered! (can use AI features)")).toHaveLength(1);
  });

  it("switches straight to a user with no short password", async () => {
    const { onUnlock } = renderPage();
    await userEvent.click(screen.getByRole("button", { name: "Continue as Ada" }));
    expect(onUnlock).toHaveBeenCalledWith(ada.id, undefined, expect.any(AbortSignal));
  });

  it("asks for the short password, sending it with ✔︎ or Enter", async () => {
    const { onUnlock } = renderPage();
    await userEvent.click(screen.getByRole("button", { name: "Continue as Bob" }));
    const field = screen.getByLabelText("Short password for Bob");
    expect(field).toHaveFocus();
    await userEvent.type(field, "2468{Enter}");
    expect(onUnlock).toHaveBeenCalledWith(bob.id, "2468", expect.any(AbortSignal));
  });

  it("says when the short password is wrong and clears it", async () => {
    renderPage({ onUnlock: vi.fn().mockResolvedValue({ status: "wrong_password" }) });
    await userEvent.click(screen.getByRole("button", { name: "Continue as Bob" }));
    await userEvent.type(screen.getByLabelText("Short password for Bob"), "1357");
    await userEvent.click(screen.getByRole("button", { name: "Switch to Bob" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("That short password is not right.");
    expect(screen.getByLabelText("Short password for Bob")).toHaveValue("");
    // Still in the field, so the next try is just typing.
    expect(screen.getByLabelText("Short password for Bob")).toHaveFocus();
  });

  it("asks for a password the cache did not know about", async () => {
    renderPage({ onUnlock: vi.fn().mockResolvedValue({ status: "password_required" }) });
    await userEvent.click(screen.getByRole("button", { name: "Continue as Ada" }));
    expect(await screen.findByLabelText("Short password for Ada")).toBeInTheDocument();
  });

  it("cancels asking with ↩ or Escape", async () => {
    renderPage();
    await userEvent.click(screen.getByRole("button", { name: "Continue as Bob" }));
    await userEvent.keyboard("{Escape}");
    expect(screen.queryByLabelText("Short password for Bob")).not.toBeInTheDocument();
  });

  it("creates a user with only a name", async () => {
    const { onCreate } = renderPage({ users: [] });
    expect(
      screen.getByRole("heading", { name: "Add yourself to get started" }),
    ).toBeInTheDocument();
    await userEvent.type(screen.getByLabelText(/Your name/), " Grace ");
    await userEvent.click(screen.getByRole("button", { name: "Add book user" }));
    expect(onCreate).toHaveBeenCalledWith({ name: "Grace" }, expect.any(AbortSignal));
  });

  it("requires a name", async () => {
    const { onCreate } = renderPage();
    await userEvent.click(screen.getByRole("button", { name: "Add book user" }));
    expect(screen.getByText("Enter your name.")).toBeInTheDocument();
    expect(onCreate).not.toHaveBeenCalled();
  });

  it("checks a new short password and that it was typed twice the same", async () => {
    const { onCreate } = renderPage();
    await userEvent.type(screen.getByLabelText(/Your name/), "Grace");
    await userEvent.type(screen.getByLabelText("Short password (optional)"), "12");
    expect(screen.getByText("Use at least 4 characters.")).toBeInTheDocument();
    await userEvent.type(screen.getByLabelText("Short password (optional)"), "34");
    await userEvent.type(screen.getByLabelText("Repeat the short password"), "1235");
    await userEvent.click(screen.getByRole("button", { name: "Add book user" }));
    expect(screen.getByText("The two short passwords are not the same.")).toBeInTheDocument();
    expect(onCreate).not.toHaveBeenCalled();

    await userEvent.clear(screen.getByLabelText("Repeat the short password"));
    await userEvent.type(screen.getByLabelText("Repeat the short password"), "1234");
    await userEvent.click(screen.getByRole("button", { name: "Add book user" }));
    expect(onCreate).toHaveBeenCalledWith(
      { name: "Grace", shortPassword: "1234" },
      expect.any(AbortSignal),
    );
  });

  it("shows why creating failed", async () => {
    renderPage({ onCreate: vi.fn().mockRejectedValue(new Error("disk full")) });
    await userEvent.type(screen.getByLabelText(/Your name/), "Grace");
    await userEvent.click(screen.getByRole("button", { name: "Add book user" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Could not create the book user: disk full",
    );
  });

  it("aborts a slow check when the page goes away", async () => {
    let signal: AbortSignal | undefined;
    const onUnlock = vi.fn((_id: UserId, _password: string | undefined, s: AbortSignal) => {
      signal = s;
      return new Promise<never>(() => undefined);
    });
    const { unmount } = render(
      <SelectUserPage users={[ada]} onUnlock={onUnlock} onCreate={vi.fn()} />,
    );
    await userEvent.click(screen.getByRole("button", { name: "Continue as Ada" }));
    expect(screen.getByRole("status")).toHaveTextContent("Checking…");
    unmount();
    expect(signal?.aborted).toBe(true);
  });
});

describe("SelectUserPage — logging in from a server", () => {
  it("is offered only when joining is possible", () => {
    renderPage();
    expect(screen.queryByRole("heading", { name: "Log in from a server" })).toBeNull();
  });

  it("logs in with the address and optional username", async () => {
    const onJoin = vi.fn().mockResolvedValue(null);
    renderPage({ onJoin, defaultServerAddress: "https://sync.example.com" });
    expect(screen.getByLabelText("Server address")).toHaveValue("https://sync.example.com");
    await userEvent.type(screen.getByLabelText("Username (optional)"), "ada");
    await userEvent.click(screen.getByRole("button", { name: "Log in with a passkey" }));
    expect(onJoin).toHaveBeenCalledWith("https://sync.example.com", "ada");
    expect(screen.getByRole("status")).toHaveTextContent("Waiting for the passkey…");
  });

  it("shows why logging in failed, and lets the user try again", async () => {
    const onJoin = vi.fn().mockResolvedValue("The passkey was not accepted.");
    renderPage({ onJoin });
    const button = screen.getByRole("button", { name: "Log in with a passkey" });
    expect(button).toBeDisabled();
    await userEvent.type(screen.getByLabelText("Server address"), "https://sync.example.com");
    await userEvent.click(button);
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Could not log in: The passkey was not accepted.",
    );
    expect(button).toBeEnabled();
  });
});

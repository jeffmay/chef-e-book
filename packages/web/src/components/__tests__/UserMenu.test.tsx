import { ServerUrl } from "@recipe-book/shared";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, it, expect, vi } from "vitest";
import { linkedServer } from "../../server/__tests__/linkedServer.ts";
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

const SERVER = ServerUrl.type.assert("https://home.example.com");

function serversProps() {
  return {
    servers: [linkedServer(SERVER, "logged_out")],
    aiServer: SERVER,
    onOpen: vi.fn(),
    onConnectNew: vi.fn(),
    onUseForAi: vi.fn(),
    onConnect: vi.fn().mockResolvedValue(undefined),
  };
}

describe("UserMenu's servers", () => {
  const trigger = () => screen.getByLabelText("User menu for Alice");
  const menu = () => {
    const details = trigger().closest("details");
    if (details === null) throw new Error("No details element");
    return details;
  };

  function renderWithServers() {
    const servers = serversProps();
    const onClose = vi.fn();
    const view = (requests: number) => (
      <>
        <UserMenu
          userName="Alice"
          onProfile={vi.fn()}
          servers={servers}
          serversRequests={requests}
          onClose={onClose}
        />
        <button>Outside</button>
      </>
    );
    const { rerender } = render(view(0));
    return { servers, onClose, request: (count: number) => rerender(view(count)) };
  }

  it("closes and opens the Servers page from its item", async () => {
    const { servers } = renderWithServers();
    await userEvent.click(trigger());

    await userEvent.click(screen.getByRole("menuitem", { name: "Servers" }));

    expect(servers.onOpen).toHaveBeenCalledOnce();
    expect(menu()).not.toHaveAttribute("open");
    await userEvent.click(trigger());
    await userEvent.click(screen.getByRole("button", { name: "🔌 Connect to Server" }));
    expect(servers.onConnectNew).toHaveBeenCalledOnce();
    expect(menu()).not.toHaveAttribute("open");
  });

  it("opens itself to show the servers when asked, and Escape gives the focus back", async () => {
    const { request, onClose } = renderWithServers();
    const outside = screen.getByRole("button", { name: "Outside" });
    outside.focus();
    expect(menu()).not.toHaveAttribute("open");

    request(1);

    expect(menu()).toHaveAttribute("open");
    expect(menu()).toHaveAttribute("data-showing-servers", "true");
    expect(screen.getByRole("menu")).toHaveFocus();
    await userEvent.keyboard("{Escape}");
    expect(menu()).not.toHaveAttribute("open");
    expect(outside).toHaveFocus();
    await waitFor(() => expect(onClose).toHaveBeenCalledOnce());
    expect(menu()).not.toHaveAttribute("data-showing-servers");
  });

  it("closes on a press outside, saying it closed", async () => {
    const { onClose } = renderWithServers();
    await userEvent.click(trigger());

    await userEvent.click(screen.getByRole("button", { name: "Outside" }));

    expect(menu()).not.toHaveAttribute("open");
    await waitFor(() => expect(onClose).toHaveBeenCalled());
  });

  it("stays open while its own buttons are pressed", async () => {
    const { servers } = renderWithServers();
    await userEvent.click(trigger());

    await userEvent.click(screen.getByRole("button", { name: `Connect ${SERVER}` }));

    expect(servers.onConnect).toHaveBeenCalledExactlyOnceWith(SERVER);
    expect(menu()).toHaveAttribute("open");
  });
});

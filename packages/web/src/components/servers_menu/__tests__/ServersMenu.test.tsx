import { ServerUrl } from "@recipe-book/shared";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import type { LinkedServer, ServerStatus } from "../../../hooks/useLinkedServers.ts";
import { linkedServer } from "../../../server/__tests__/linkedServer.ts";
import { describeConnection, ServersMenu } from "../ServersMenu.tsx";

const HOME = ServerUrl.type.assert("https://home.example.com");
const WORK = ServerUrl.type.assert("https://work.example.com");

const entry = (
  server: ServerUrl,
  status: ServerStatus,
  changes: Partial<LinkedServer> = {},
): LinkedServer => ({ ...linkedServer(server), status, ...changes });

function renderMenu(servers: LinkedServer[], aiServer: ServerUrl | undefined = HOME) {
  const props = {
    onOpen: vi.fn(),
    onConnectNew: vi.fn(),
    onUseForAi: vi.fn(),
    onConnect: vi.fn<(server: ServerUrl) => Promise<void>>().mockResolvedValue(undefined),
  };
  render(<ServersMenu servers={servers} aiServer={aiServer} {...props} />);
  return props;
}

const row = (server: ServerUrl) => within(screen.getByRole("listitem", { name: server }));

describe("ServersMenu", () => {
  it("marks the server AI requests go to, and offers to use another", async () => {
    const synced = { state: "synced", at: 1 } as const;
    const props = renderMenu([entry(HOME, synced), entry(WORK, synced)]);

    expect(row(HOME).getByRole("img", { name: "Receives AI requests" })).toHaveTextContent("⚡️");
    expect(row(HOME).queryByRole("button")).not.toBeInTheDocument();
    expect(row(WORK).queryByRole("img")).not.toBeInTheDocument();
    expect(row(WORK).getByText("Connected")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: `Use ${WORK} for AI` }));

    expect(props.onUseForAi).toHaveBeenCalledExactlyOnceWith(WORK);
  });

  it("offers to connect to a server with no session", async () => {
    const props = renderMenu([entry(HOME, { state: "logged_out" })]);

    expect(row(HOME).getByText("Not connected")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: `Connect ${HOME}` }));

    expect(props.onConnect).toHaveBeenCalledExactlyOnceWith(HOME);
  });

  it("shows what went wrong, and offers to retry", async () => {
    const props = renderMenu([
      entry(
        HOME,
        { state: "unavailable", message: "no" },
        { error: `${HOME} could not be reached.`, ai_error: "It could not be reached." },
      ),
      entry(WORK, { state: "logged_out" }, { error: "The passkey was not used." }),
    ]);

    expect(
      row(HOME)
        .getAllByRole("alert")
        .map((alert) => alert.textContent),
    ).toEqual([`${HOME} could not be reached.`, "Server AI: It could not be reached."]);
    expect(screen.getByRole("button", { name: `Retry ${WORK}` })).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: `Retry ${HOME}` }));
    expect(props.onConnect).toHaveBeenCalledExactlyOnceWith(HOME);
  });

  it("goes by the last sync while a server syncs again", () => {
    renderMenu([
      entry(HOME, { state: "syncing" }, { last_status: { state: "synced", at: 1 } }),
      entry(WORK, { state: "syncing" }, { last_status: { state: "logged_out" } }),
    ]);

    expect(row(HOME).getByText("Connected")).toBeInTheDocument();
    expect(row(HOME).queryByRole("button")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: `Connect ${WORK}` })).toBeInTheDocument();
  });

  it("keeps the buttons to connect from being pressed twice", async () => {
    const props = renderMenu([entry(HOME, { state: "logged_out" })]);
    props.onConnect.mockReturnValue(new Promise(() => {}));
    const button = screen.getByRole("button", { name: `Connect ${HOME}` });

    await userEvent.click(button);

    expect(button).toBeDisabled();
  });

  it("opens the Servers page, at the link form from Connect to Server", async () => {
    const props = renderMenu([]);

    await userEvent.click(screen.getByRole("menuitem", { name: "Servers" }));
    expect(props.onOpen).toHaveBeenCalledOnce();
    expect(screen.queryByRole("listitem")).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "🔌 Connect to Server" }));
    expect(props.onConnectNew).toHaveBeenCalledOnce();
  });
});

describe("describeConnection", () => {
  it("says whether a server is connected", () => {
    expect(describeConnection({ state: "idle" })).toBe("Connecting…");
    expect(describeConnection({ state: "syncing" })).toBe("Connecting…");
    expect(describeConnection({ state: "synced", at: 1 })).toBe("Connected");
    expect(describeConnection({ state: "refused", message: "no" })).toBe("Connected");
    expect(describeConnection({ state: "invalid", message: "no" })).toBe("Connected");
    expect(describeConnection({ state: "logged_out" })).toBe("Not connected");
    expect(describeConnection({ state: "unavailable", message: "no" })).toBe("Not connected");
  });
});

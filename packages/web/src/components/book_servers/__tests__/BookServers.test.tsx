import {
  AccessRequestId,
  fixedId,
  ServerUrl,
  testUser,
  type AccessRequest,
  type BookAccess,
} from "@recipe-book/shared";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import type { BookServer } from "../../../hooks/useBookServerSync.ts";
import { BookServers } from "../BookServers.tsx";

const SERVER = ServerUrl.type.assert("https://sync.example.com");
const ADA = testUser("ada", "Ada");
const BOB = testUser("bob", "Bob");

const REQUEST = {
  id: fixedId(AccessRequestId, "bob-asks"),
  user_id: BOB.user_id,
  user_name: "Bob",
  role: "viewer",
  requested_at: 2,
} as const satisfies AccessRequest;

const ACCESS = {
  members: { [ADA.user_id]: { role: "owner", added_at: 1 } },
  requests: { [REQUEST.id]: REQUEST },
  updated_at: 2,
} as const satisfies BookAccess;

function server(overrides: Partial<BookServer> = {}): BookServer {
  return {
    server: SERVER,
    on_server: true,
    status: { state: "synced", role: "owner", at: 0 },
    access: ACCESS,
    role: "owner",
    my_request: undefined,
    ...overrides,
  };
}

function renderSection(servers: BookServer[]) {
  const props = {
    servers,
    onSyncNow: vi.fn(),
    onShare: vi.fn().mockResolvedValue(null),
    onRequestRole: vi.fn().mockResolvedValue(null),
    onWithdraw: vi.fn().mockResolvedValue(null),
    onApprove: vi.fn().mockResolvedValue(null),
    onDecline: vi.fn().mockResolvedValue(null),
    loadOwners: vi.fn().mockResolvedValue([{ name: "Ada" }]),
  };
  render(<BookServers {...props} />);
  return props;
}

describe("BookServers", () => {
  it("says the book is only here when no server is linked", () => {
    renderSection([]);
    expect(screen.getByText(/only on this device/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Sync now" })).toBeNull();
  });

  it("puts the book on a server it is not on", async () => {
    const props = renderSection([
      server({ on_server: false, access: undefined, role: undefined, status: { state: "idle" } }),
    ]);
    await userEvent.click(screen.getByRole("button", { name: `Put this book on ${SERVER}` }));
    expect(props.onShare).toHaveBeenCalledWith(SERVER);
  });

  it("shows why putting the book on a server failed", async () => {
    const props = renderSection([
      server({ on_server: false, access: undefined, role: undefined, status: { state: "idle" } }),
    ]);
    props.onShare.mockResolvedValue("Log in to that server first (on the Servers page).");
    await userEvent.click(screen.getByRole("button", { name: `Put this book on ${SERVER}` }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Log in to that server first");
  });

  it("lets an owner approve a request with a chosen role, or decline it", async () => {
    const props = renderSection([server()]);
    expect(screen.getByText(/You are an owner here/)).toBeInTheDocument();
    const requests = screen.getByRole("list", { name: "Requests for a role" });
    expect(within(requests).getByText(/asks to be a viewer/)).toBeInTheDocument();
    await userEvent.selectOptions(screen.getByLabelText("Role for Bob"), "editor");
    await userEvent.click(screen.getByRole("button", { name: "Approve Bob" }));
    expect(props.onApprove).toHaveBeenCalledWith(SERVER, REQUEST.id, "editor");
    await userEvent.click(screen.getByRole("button", { name: "Decline Bob" }));
    expect(props.onDecline).toHaveBeenCalledWith(SERVER, REQUEST.id);
  });

  it("does not show requests to an editor", () => {
    renderSection([server({ role: "editor", status: { state: "synced", role: "editor", at: 0 } })]);
    expect(screen.getByText("You are an editor here.")).toBeInTheDocument();
    expect(screen.queryByRole("list", { name: "Requests for a role" })).toBeNull();
  });

  it("lets someone with no role see the owners and ask for one", async () => {
    const props = renderSection([server({ role: undefined, status: { state: "no_role" } })]);
    expect(await screen.findByText("Its owners: Ada.")).toBeInTheDocument();
    await userEvent.selectOptions(screen.getByLabelText("Role to ask for"), "viewer");
    await userEvent.click(screen.getByRole("button", { name: "Ask for a role" }));
    expect(props.onRequestRole).toHaveBeenCalledWith(SERVER, "viewer");
  });

  it("shows a waiting request, which can be withdrawn", async () => {
    const props = renderSection([
      server({ role: undefined, status: { state: "no_role" }, my_request: REQUEST }),
    ]);
    expect(await screen.findByText(/You asked to be a viewer/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Withdraw" }));
    expect(props.onWithdraw).toHaveBeenCalledWith(SERVER, REQUEST.id);
  });

  it("says to log in when the session has ended, and syncs on request", async () => {
    const props = renderSection([server({ status: { state: "logged_out" } })]);
    expect(screen.getByText(/Log in to this server on the Servers page/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Sync now" }));
    expect(props.onSyncNow).toHaveBeenCalled();
  });
});

describe("BookServers members", () => {
  it("lists a member's book members, with the badge on those licensed", async () => {
    const loadMembers = vi.fn().mockResolvedValue([
      { user_id: ADA.user_id, name: "Ada", role: "owner", licensed: true },
      { user_id: BOB.user_id, name: "Bob", role: "viewer" },
    ]);
    render(
      <BookServers
        servers={[server()]}
        onSyncNow={vi.fn()}
        onShare={vi.fn()}
        onRequestRole={vi.fn()}
        onWithdraw={vi.fn()}
        onApprove={vi.fn()}
        onDecline={vi.fn()}
        loadOwners={vi.fn()}
        loadMembers={loadMembers}
      />,
    );

    const members = await screen.findByRole("list", { name: `Members on ${SERVER}` });
    const rows = within(members).getAllByRole("listitem");
    expect(rows.map((row) => row.textContent)).toEqual(["Ada ⚡️ (owner)", "Bob (viewer)"]);
    expect(
      within(rows[0] ?? members).getByTitle("Server powered! (can use AI features)"),
    ).toBeVisible();
    expect(loadMembers).toHaveBeenCalledWith(SERVER);
  });

  it("says why the members could not be read, and lists none without a role", async () => {
    const loadMembers = vi.fn().mockResolvedValue("The server could not be reached.");
    render(
      <BookServers
        servers={[
          server(),
          server({
            server: ServerUrl.type.assert("https://other.example.com"),
            role: undefined,
            status: { state: "no_role" },
          }),
        ]}
        onSyncNow={vi.fn()}
        onShare={vi.fn()}
        onRequestRole={vi.fn()}
        onWithdraw={vi.fn()}
        onApprove={vi.fn()}
        onDecline={vi.fn()}
        loadOwners={vi.fn().mockResolvedValue([])}
        loadMembers={loadMembers}
      />,
    );

    expect(await screen.findByText("The server could not be reached.")).toBeInTheDocument();
    expect(loadMembers).toHaveBeenCalledOnce();
  });
});

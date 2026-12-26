import {
  ServerUrl,
  signDeviceRequest,
  testDevice,
  testUser,
  type SyncFailure,
} from "@recipe-book/shared";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import type { DeviceRequestView, LinkedServer } from "../../../hooks/useLinkedServers.ts";
import { fakeServerUsers } from "../../../server/__tests__/fakeServerUsers.ts";
import { describeServerStatus, LinkedServers } from "../LinkedServers.tsx";

const SERVER = ServerUrl.type.assert("https://sync.example.com");
const ADA = testUser("ada", "Ada");
const TABLET = testDevice("tablet", 9);

const REQUEST = {
  request: signDeviceRequest({
    user_id: ADA.user_id,
    device: TABLET.key,
    secret_key: TABLET.secret_key,
  }),
  device: TABLET.key,
  requested_at: 1_800_000_000_000,
} as const satisfies DeviceRequestView;

const NO_SERVERS: LinkedServer[] = [];
const NO_FAILURES: SyncFailure[] = [];

function renderSection(overrides: Partial<Parameters<typeof LinkedServers>[0]> = {}) {
  const props = {
    servers: NO_SERVERS,
    syncFailures: NO_FAILURES,
    username: undefined,
    deviceOnAccount: true,
    defaultAddress: "https://sync.example.com",
    onSyncNow: vi.fn(),
    onLink: vi.fn().mockResolvedValue(null),
    onLogIn: vi.fn().mockResolvedValue(null),
    onLogOut: vi.fn().mockResolvedValue(undefined),
    onUnlink: vi.fn().mockResolvedValue(null),
    onApprove: vi.fn().mockResolvedValue(null),
    onDecline: vi.fn().mockResolvedValue(null),
    onDismissFailure: vi.fn(),
    ...overrides,
  };
  render(<LinkedServers {...props} />);
  return props;
}

describe("LinkedServers", () => {
  it("says the account is only here until a server is linked", () => {
    renderSection();
    expect(screen.getByText(/Your account is only on this device/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Sync now" })).toBeNull();
  });

  it("links a server with the address and username typed", async () => {
    const props = renderSection({ username: "ada" });
    expect(screen.getByLabelText("Server address")).toHaveValue("https://sync.example.com");
    expect(screen.getByLabelText("Username")).toHaveValue("ada");
    await userEvent.clear(screen.getByLabelText("Username"));
    await userEvent.type(screen.getByLabelText("Username"), "ada.l");
    await userEvent.click(screen.getByRole("button", { name: "Link with a passkey" }));
    expect(props.onLink).toHaveBeenCalledWith("https://sync.example.com", "ada.l", true);
  });

  it("says a server joined before asks for the passkey made then", () => {
    renderSection();
    expect(screen.getByText(/A server you joined before asks for that passkey/)).toBeVisible();
  });

  it("keeps the link form filled in to try again when linking again fails", async () => {
    const message =
      "This server already knows you, so linking it again needs your passkey for it. Ask the " +
      "server's admin to remove you (admin console, Book users).";
    const onLink = vi
      .fn()
      .mockResolvedValueOnce({ step: "passkey", message })
      .mockResolvedValue(null);
    renderSection({ username: "ada", onLink });
    const link = screen.getByRole("button", { name: "Link with a passkey" });

    await userEvent.click(link);
    expect(screen.getByRole("alert")).toHaveTextContent(message);
    expect(screen.getByLabelText("Username")).toHaveValue("ada");
    expect(link).toBeEnabled();

    await userEvent.click(link);
    expect(onLink).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("uses the server it links for AI unless unticked", async () => {
    const props = renderSection({ username: "ada" });
    const useAi = screen.getByRole("checkbox", { name: "Use this server for AI" });
    expect(useAi).toBeChecked();

    await userEvent.click(useAi);
    await userEvent.click(screen.getByRole("button", { name: "Link with a passkey" }));

    expect(props.onLink).toHaveBeenCalledWith("https://sync.example.com", "ada", false);
  });

  it("focuses the server address when asked to, once for each time", async () => {
    const props = {
      servers: NO_SERVERS,
      syncFailures: NO_FAILURES,
      username: undefined,
      defaultAddress: "",
      onSyncNow: vi.fn(),
      onLink: vi.fn(),
      onLogIn: vi.fn(),
      onLogOut: vi.fn(),
      onUnlink: vi.fn(),
      onApprove: vi.fn(),
      onDecline: vi.fn(),
      onDismissFailure: vi.fn(),
    };
    // The form is not there while the account loads
    const { rerender } = render(
      <LinkedServers {...props} deviceOnAccount={undefined} focusLinkRequest="first" />,
    );
    rerender(<LinkedServers {...props} deviceOnAccount focusLinkRequest="first" />);
    const address = screen.getByLabelText("Server address");
    expect(address).toHaveFocus();

    address.blur();
    rerender(<LinkedServers {...props} deviceOnAccount focusLinkRequest="first" />);
    expect(address).not.toHaveFocus();
    rerender(<LinkedServers {...props} deviceOnAccount focusLinkRequest="second" />);
    expect(address).toHaveFocus();
  });

  it("shows why a link failed", async () => {
    renderSection({ onLink: vi.fn().mockResolvedValue({ step: "username", message: "taken" }) });
    await userEvent.type(screen.getByLabelText("Username"), "ada");
    await userEvent.click(screen.getByRole("button", { name: "Link with a passkey" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("taken");
  });

  it("offers to log in to a server that has no session", async () => {
    const props = renderSection({
      servers: [{ server: SERVER, status: { state: "logged_out" }, device_requests: [] }],
    });
    expect(screen.getByText("Logged out. Log in to sync your account here.")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Log in" }));
    expect(props.onLogIn).toHaveBeenCalledWith(SERVER);
  });

  it("logs out of, and syncs, a server with a session", async () => {
    const props = renderSection({
      servers: [{ server: SERVER, status: { state: "synced", at: 0 }, device_requests: [] }],
    });
    await userEvent.click(screen.getByRole("button", { name: "Log out" }));
    expect(props.onLogOut).toHaveBeenCalledWith(SERVER);
    await userEvent.click(screen.getByRole("button", { name: "Sync now" }));
    expect(props.onSyncNow).toHaveBeenCalled();
  });

  it("unlinks a server only after confirming", async () => {
    const props = renderSection({
      servers: [{ server: SERVER, status: { state: "idle" }, device_requests: [] }],
    });
    await userEvent.click(screen.getByRole("button", { name: `Unlink ${SERVER}` }));
    const dialog = screen.getByRole("dialog");
    await userEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(props.onUnlink).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole("button", { name: `Unlink ${SERVER}` }));
    await userEvent.click(
      within(screen.getByRole("dialog")).getByRole("button", { name: "Unlink" }),
    );
    expect(props.onUnlink).toHaveBeenCalledWith(SERVER);
  });

  it("approves or declines a new device", async () => {
    const props = renderSection({
      servers: [{ server: SERVER, status: { state: "synced", at: 0 }, device_requests: [REQUEST] }],
    });
    expect(screen.getByText(/asks to join your account/)).toHaveTextContent("tablet");
    await userEvent.click(screen.getByRole("button", { name: "Approve tablet" }));
    expect(props.onApprove).toHaveBeenCalledWith(REQUEST);
    await userEvent.click(screen.getByRole("button", { name: "Decline" }));
    expect(props.onDecline).toHaveBeenCalledWith(SERVER, REQUEST);
  });

  it("lists updates a server refused, and dismisses them", async () => {
    const props = renderSection({
      syncFailures: [
        {
          failure_id: "sync_user x",
          server: SERVER,
          operation: "sync_user",
          message: "no thank you",
          failed_at: 1_800_000_000_000,
        },
      ],
    });
    expect(screen.getByText(/refused an update on/)).toHaveTextContent("no thank you");
    await userEvent.click(screen.getByRole("button", { name: "Dismiss" }));
    expect(props.onDismissFailure).toHaveBeenCalledWith("sync_user x");
  });

  it("on a device waiting for approval, says so and offers no changes to the account", () => {
    renderSection({
      deviceOnAccount: false,
      servers: [{ server: SERVER, status: { state: "synced", at: 0 }, device_requests: [] }],
    });
    expect(screen.getByRole("status")).toHaveTextContent("This device is waiting for approval.");
    expect(screen.queryByRole("button", { name: `Unlink ${SERVER}` })).toBeNull();
    expect(screen.queryByRole("button", { name: "Link with a passkey" })).toBeNull();
  });

  it("while the account loads, offers no changes to it and does not say it is waiting", () => {
    renderSection({
      deviceOnAccount: undefined,
      servers: [{ server: SERVER, status: { state: "idle" }, device_requests: [] }],
    });
    expect(screen.queryByRole("status")).toBeNull();
    expect(screen.queryByRole("button", { name: `Unlink ${SERVER}` })).toBeNull();
    expect(screen.queryByRole("button", { name: "Link with a passkey" })).toBeNull();
    expect(screen.queryByLabelText("Server address")).toBeNull();
  });
});

describe("describeServerStatus", () => {
  it("words each state", () => {
    expect(describeServerStatus({ state: "idle" })).toBe("Not synced yet.");
    expect(describeServerStatus({ state: "syncing" })).toBe("Syncing…");
    expect(describeServerStatus({ state: "refused", message: "m" })).toBe(
      "Refused the last update: m",
    );
    expect(describeServerStatus({ state: "unavailable", message: "gone" })).toBe("gone");
    expect(describeServerStatus({ state: "invalid", message: "m" })).toMatch(/does not trust/);
    expect(describeServerStatus({ state: "synced", at: 0 })).toMatch(/^Synced at /);
  });
});

describe("LinkedServers Server AI", () => {
  const licenseApi = () => {
    const fake = fakeServerUsers({
      authed: async (run) => run(ADA.user_id),
      usernameOf: () => "ada",
      now: () => 1,
    });
    fake.grantLicense(ADA.user_id, "ada");
    return fake.methods;
  };

  it("shows each logged-in server's license", async () => {
    const api = licenseApi();
    const onRefreshServerUser = vi.fn().mockResolvedValue(undefined);
    const summary = await api.serverUser();
    if (!summary.ok) throw new Error(summary.error);
    const apiFor = vi.fn().mockReturnValue(api);
    renderSection({
      servers: [
        {
          server: SERVER,
          status: { state: "synced", at: 1 },
          device_requests: [],
          server_user: summary.value.server_user,
        },
      ],
      apiFor,
      onRefreshServerUser,
    });

    const section = screen.getByRole("region", { name: `Server AI on ${SERVER}` });
    expect(within(section).getByText("You can use Server AI here.")).toBeInTheDocument();
    expect(apiFor).toHaveBeenCalledWith(SERVER);
  });

  it("leaves it out for a server it is logged out of", () => {
    renderSection({
      servers: [{ server: SERVER, status: { state: "logged_out" }, device_requests: [] }],
      apiFor: vi.fn().mockReturnValue(licenseApi()),
      onRefreshServerUser: vi.fn(),
    });

    expect(screen.queryByRole("region", { name: /Server AI/ })).not.toBeInTheDocument();
  });
});

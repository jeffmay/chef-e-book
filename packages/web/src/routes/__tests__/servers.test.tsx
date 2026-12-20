import { DeviceId, fixedId, ServerUrl, UserId } from "@recipe-book/shared";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createMemoryRouter, RouterProvider, useNavigate } from "react-router";
import { describe, expect, it, vi } from "vitest";
import * as Y from "yjs";
import { UserContext, type UserContextValue } from "../../contexts/userContext.ts";
import type { LinkedServersStore } from "../../hooks/useLinkedServers.ts";
import { fakeUserServer } from "../../server/__tests__/fakeUserServer.ts";
import Servers from "../servers.tsx";
import type { ServersState } from "../serversState.ts";

const SERVER = ServerUrl.type.assert("https://sync.example.com");

function userContext(linkServer: LinkedServersStore["linkServer"]): UserContextValue {
  const fake = fakeUserServer(SERVER);
  return {
    user: {
      id: fixedId(UserId, "ada"),
      name: "Ada",
      device_id: fixedId(DeviceId, "device"),
      has_short_password: false,
      created_at: 1,
      last_used_at: 1,
    },
    switchUser: () => {},
    doc: new Y.Doc(),
    account: {
      id: fixedId(UserId, "ada"),
      name: "Ada",
      devices: [],
      known_device_ids: [],
      servers: [],
      passkeys: [],
      created_at: 1,
      updated_at: 1,
    },
    deviceOnAccount: true,
    syncFailures: [],
    dismissSyncFailure: () => {},
    rename: async () => {},
    setShortPassword: async () => {},
    servers: {
      servers: [],
      aiServer: undefined,
      setAiServer: () => {},
      connect: async () => {},
      reconnections: 0,
      reportAiFailure: () => {},
      menuRequests: 0,
      clearErrors: () => {},
      licensed: undefined,
      refreshServerUser: async () => {},
      apiFor: () => fake.api,
      syncNow: () => {},
      linkServer,
      logIn: async () => null,
      logOut: async () => {},
      unlinkServer: async () => null,
      approveDevice: async () => null,
      declineDevice: async () => null,
    },
  };
}

/** A page that asks for the Servers page at its link form, as the header menu does. */
function Elsewhere() {
  const navigate = useNavigate();
  return (
    <button
      onClick={() =>
        void navigate("/servers", { state: { linkServer: true } satisfies ServersState })
      }
    >
      Connect to Server
    </button>
  );
}

function renderAt(path: string, linkServer = vi.fn().mockResolvedValue(null)) {
  const router = createMemoryRouter(
    [
      { path: "/", Component: Elsewhere },
      { path: "/servers", Component: Servers },
    ],
    { initialEntries: [path] },
  );
  render(
    <UserContext.Provider value={userContext(linkServer)}>
      <RouterProvider router={router} />
    </UserContext.Provider>,
  );
  return { linkServer, router };
}

describe("the Servers route", () => {
  it("leaves the focus alone when simply opened", () => {
    renderAt("/servers");

    expect(screen.getByRole("heading", { name: "Servers", level: 1 })).toBeInTheDocument();
    expect(screen.getByLabelText("Server address")).not.toHaveFocus();
  });

  it("focuses the server address when asked to link one", async () => {
    renderAt("/");

    await userEvent.click(screen.getByRole("button", { name: "Connect to Server" }));

    expect(await screen.findByLabelText("Server address")).toHaveFocus();
  });

  it("links a server, for AI or not, and goes back with Done", async () => {
    const { linkServer, router } = renderAt("/");
    await userEvent.click(screen.getByRole("button", { name: "Connect to Server" }));
    await userEvent.type(await screen.findByLabelText("Server address"), SERVER);
    await userEvent.type(screen.getByLabelText("Username"), "ada");
    await userEvent.click(screen.getByRole("checkbox", { name: "Use this server for AI" }));
    await userEvent.click(screen.getByRole("button", { name: "Link with a passkey" }));

    expect(linkServer).toHaveBeenCalledExactlyOnceWith(SERVER, "ada", { forAi: false });
    await userEvent.click(screen.getByRole("button", { name: "Done" }));
    expect(router.state.location.pathname).toBe("/");
  });
});

import { DeviceId, fixedId, ServerUrl, UserId, type UserServerApi } from "@recipe-book/shared";
import { renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";
import * as Y from "yjs";
import { UserContext, type UserContextValue } from "../../contexts/userContext.ts";
import { fakeUserServer } from "../../server/__tests__/fakeUserServer.ts";
import type { LinkedServer, LinkedServersStore } from "../useLinkedServers.ts";
import { useAiServers } from "../useAiServers.ts";

const ADA = fixedId(UserId, "ada");
const ONE = ServerUrl.type.assert("https://one.example.com");
const TWO = ServerUrl.type.assert("https://two.example.com");

const reportAiFailure = vi.fn<(server: ServerUrl, message: string) => void>();

/** A signed-in user linking `servers`, whose APIs are fake servers. */
function userWith(
  servers: LinkedServer[],
  apiFor: (server: ServerUrl) => UserServerApi,
  changes: Partial<LinkedServersStore> = {},
) {
  const store: LinkedServersStore = {
    servers,
    aiServer: servers[0]?.server,
    setAiServer: () => {},
    connect: async () => {},
    reconnections: 0,
    reportAiFailure,
    menuRequests: 0,
    clearErrors: () => {},
    licensed: undefined,
    refreshServerUser: async () => {},
    apiFor,
    syncNow: () => {},
    linkServer: async () => null,
    logIn: async () => null,
    logOut: async () => {},
    unlinkServer: async () => null,
    approveDevice: async () => null,
    declineDevice: async () => null,
    ...changes,
  };
  const value: UserContextValue = {
    user: {
      id: ADA,
      name: "Ada",
      device_id: fixedId(DeviceId, "device"),
      has_short_password: false,
      created_at: 1,
      last_used_at: 1,
    },
    switchUser: () => {},
    servers: store,
    doc: new Y.Doc(),
    account: undefined,
    deviceOnAccount: true,
    syncFailures: [],
    dismissSyncFailure: () => {},
    rename: async () => {},
    setShortPassword: async () => {},
  };
  return value;
}

const linked = (server: ServerUrl, at: number): LinkedServer => ({
  server,
  status: { state: "synced", at },
  device_requests: [],
});

describe("useAiServers", () => {
  it("has no servers outside a signed-in shell", () => {
    const { result } = renderHook(() => useAiServers());

    expect(result.current.servers).toEqual([]);
    expect(() => result.current.aiFor(ONE)).toThrow("There is no user to run server AI for.");
  });

  it("says which server AI goes to and when one comes back, and reports failures", () => {
    const apiFor = (server: ServerUrl) => fakeUserServer(server).api;
    let value = userWith([linked(ONE, 1), linked(TWO, 1)], apiFor, { aiServer: TWO });
    const wrapper = ({ children }: { children: ReactNode }) => (
      <UserContext.Provider value={value}>{children}</UserContext.Provider>
    );
    const { result, rerender } = renderHook(() => useAiServers(), { wrapper });

    expect(result.current).toMatchObject({ active: TWO, reconnections: 0 });
    result.current.reportFailure(TWO, "Its model is off.");
    expect(reportAiFailure).toHaveBeenCalledExactlyOnceWith(TWO, "Its model is off.");

    value = userWith([linked(ONE, 1), linked(TWO, 1)], apiFor, {
      aiServer: ONE,
      reconnections: 1,
    });
    rerender();
    expect(result.current).toMatchObject({ active: ONE, reconnections: 1 });
  });

  it("lists the user's linked servers, and keeps one AI for each", async () => {
    const fakes = new Map([ONE, TWO].map((server) => [server, fakeUserServer(server)] as const));
    const apiFor = vi.fn((server: ServerUrl) => {
      const fake = fakes.get(server);
      if (fake === undefined) throw new Error(`No fake for ${server}`);
      return fake.api;
    });
    let value = userWith([linked(ONE, 1), linked(TWO, 1)], apiFor);
    const wrapper = ({ children }: { children: ReactNode }) => (
      <UserContext.Provider value={value}>{children}</UserContext.Provider>
    );

    const { result, rerender } = renderHook(() => useAiServers(), { wrapper });

    expect(result.current.servers).toEqual([ONE, TWO]);
    const ai = result.current.aiFor(TWO);
    expect(result.current.aiFor(TWO)).toBe(ai);
    expect(ai.server).toBe(TWO);
    await expect(ai.status()).resolves.toMatchObject({ available: true, jobs: true });
    expect(apiFor).toHaveBeenCalledOnce();

    // A sync changes the servers' statuses, not which servers there are
    const before = result.current;
    value = userWith([linked(ONE, 2), linked(TWO, 2)], apiFor);
    rerender();
    expect(result.current).toBe(before);

    value = userWith([linked(ONE, 2)], apiFor);
    rerender();
    expect(result.current.servers).toEqual([ONE]);
  });
});

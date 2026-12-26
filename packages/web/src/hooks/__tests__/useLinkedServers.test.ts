import { ServerUrl, signDeviceRequest, testDevice, type UserAccount } from "@recipe-book/shared";
import { act, renderHook, waitFor } from "@testing-library/react";
import { IDBFactory, IDBKeyRange } from "fake-indexeddb";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  fakeAuthenticator,
  fakeUserServer,
  FAKE_PASSKEY,
} from "../../server/__tests__/fakeUserServer.ts";
import { readAiServerChoice } from "../../storage/aiServerChoice.ts";
import { createDeviceUser, signAccountChanges } from "../../storage/userDatabases.ts";
import type { UserRegistryEntry } from "../../storage/userRegistry.ts";
import { licensedOn, useLinkedServers, type LinkedServersDeps } from "../useLinkedServers.ts";
import { useUserAccount } from "../useUserAccount.ts";

const SERVER = ServerUrl.type.assert("https://sync.example.com");
const TABLET = testDevice("tablet", 9, 5_000);

beforeEach(() => {
  localStorage.clear();
  globalThis.indexedDB = new IDBFactory();
  globalThis.IDBKeyRange = IDBKeyRange;
});

const noop = (_account: UserAccount) => undefined;

/** The first item, failing the test when there is none. */
function first<T>(items: readonly T[] | undefined): T {
  const item = items?.[0];
  if (item === undefined) throw new Error("expected at least one item");
  return item;
}

const NOW = 1_800_000_000_000;

async function setUp() {
  const fake = fakeUserServer(SERVER, { now: () => NOW });
  const deps: LinkedServersDeps = {
    apiFor: () => fake.api,
    authenticator: fakeAuthenticator,
    discover: async (address) =>
      address === SERVER ? { ok: true, server: SERVER } : { ok: false, message: "not a server" },
    sign: signAccountChanges,
    now: () => NOW,
  };
  const entry = await createDeviceUser({ name: "Ada" });
  const hook = renderHook(
    ({ user }: { user: UserRegistryEntry }) => {
      const account = useUserAccount(user, noop);
      const servers = useLinkedServers(
        account.doc,
        user.id,
        account.account,
        account.deviceOnAccount,
        deps,
      );
      return { account, servers };
    },
    { initialProps: { user: entry } },
  );
  await waitFor(() => expect(hook.result.current.account.account?.name).toBe("Ada"));
  return { ...hook, fake, entry, deps };
}

async function setUpLinked() {
  const ctx = await setUp();
  let failure: unknown;
  await act(async () => {
    failure = await ctx.result.current.servers.linkServer(SERVER, "ada");
  });
  expect(failure).toBeNull();
  await waitFor(() => expect(ctx.result.current.servers.servers[0]?.status.state).toBe("synced"));
  return ctx;
}

describe("useLinkedServers", () => {
  it("lists nothing and syncs nothing before a server is linked", async () => {
    const { result } = await setUp();
    expect(result.current.servers.servers).toEqual([]);
  });

  it("links a server with a username and passkey", async () => {
    const { result, fake, entry } = await setUpLinked();
    expect(result.current.account.account?.servers).toEqual([SERVER]);
    expect(result.current.account.account?.username).toBe("ada");
    expect(fake.account(entry.id)?.passkeys.map((p) => p.credential_id)).toEqual([
      FAKE_PASSKEY.credential_id,
    ]);
    expect(fake.state.session).toBe(entry.id);
  });

  it("says why a link failed, and leaves the account alone", async () => {
    const { result } = await setUp();
    let failure: unknown;
    await act(async () => {
      failure = await result.current.servers.linkServer("https://elsewhere.example", "ada");
    });
    expect(failure).toEqual({ step: "address", message: "not a server" });
    expect(result.current.account.account?.servers).toEqual([]);
  });

  it("links a server again after unlinking it, with the passkey made the first time", async () => {
    const { result, fake, entry, deps } = await setUpLinked();
    await act(async () => {
      expect(await result.current.servers.unlinkServer(SERVER)).toBeNull();
    });
    await waitFor(() => expect(result.current.servers.servers).toEqual([]));
    const create = vi.fn(fakeAuthenticator.create);
    deps.authenticator = { ...fakeAuthenticator, create };

    await act(async () => {
      expect(await result.current.servers.linkServer(SERVER, "ada")).toBeNull();
    });

    await waitFor(() => expect(result.current.servers.servers[0]?.status.state).toBe("synced"));
    expect(create).not.toHaveBeenCalled();
    expect(fake.account(entry.id)?.servers).toEqual([SERVER]);
    expect(fake.account(entry.id)?.passkeys).toHaveLength(1);
    expect(fake.state.session).toBe(entry.id);
  });

  it("can try linking again after the passkey prompt is cancelled", async () => {
    const { result, deps } = await setUpLinked();
    await act(async () => {
      await result.current.servers.unlinkServer(SERVER);
    });
    await waitFor(() => expect(result.current.servers.servers).toEqual([]));
    deps.authenticator = {
      ...fakeAuthenticator,
      get: () => Promise.reject(new Error("cancelled")),
    };

    let failure: unknown;
    await act(async () => {
      failure = await result.current.servers.linkServer(SERVER, "ada");
    });
    expect(failure).toEqual({ step: "passkey", message: expect.stringContaining("cancelled") });
    expect(result.current.account.account?.servers).toEqual([]);

    deps.authenticator = fakeAuthenticator;
    await act(async () => {
      expect(await result.current.servers.linkServer(SERVER, "ada")).toBeNull();
    });
    await waitFor(() => expect(result.current.account.account?.servers).toEqual([SERVER]));
  });

  it("syncs each change made on this device", async () => {
    const { result, fake, entry } = await setUpLinked();
    await act(() => result.current.account.rename("Ada L."));
    await waitFor(() => expect(fake.account(entry.id)?.name).toBe("Ada L."));
  });

  it("asks to log in when the session is gone, and syncs once logged in", async () => {
    const { result, fake } = await setUpLinked();
    fake.state.session = null;
    act(() => result.current.servers.syncNow());
    await waitFor(() =>
      expect(result.current.servers.servers[0]?.status).toEqual({ state: "logged_out" }),
    );
    await act(async () => {
      expect(await result.current.servers.logIn(SERVER)).toBeNull();
    });
    expect(result.current.servers.servers[0]?.status.state).toBe("synced");
  });

  it("logs out", async () => {
    const { result, fake } = await setUpLinked();
    await act(() => result.current.servers.logOut(SERVER));
    expect(fake.state.session).toBeNull();
    expect(result.current.servers.servers[0]?.status).toEqual({ state: "logged_out" });
  });

  it("keeps a refusal on the account until it is dismissed", async () => {
    const { result, fake } = await setUpLinked();
    fake.state.refuse = "no thank you";
    act(() => result.current.servers.syncNow());
    await waitFor(() =>
      expect(result.current.servers.servers[0]?.status).toEqual({
        state: "refused",
        message: "no thank you",
      }),
    );
    expect(result.current.account.syncFailures).toEqual([
      expect.objectContaining({ server: SERVER, operation: "sync_user", message: "no thank you" }),
    ]);
    fake.state.refuse = null;
    act(() =>
      result.current.account.dismissSyncFailure(
        first(result.current.account.syncFailures).failure_id,
      ),
    );
    await waitFor(() => expect(result.current.account.syncFailures).toEqual([]));
    await waitFor(() => expect(result.current.servers.servers[0]?.status.state).toBe("synced"));
  });

  it("says when a server cannot be reached", async () => {
    const { result, fake } = await setUpLinked();
    fake.state.reachable = false;
    act(() => result.current.servers.syncNow());
    await waitFor(() =>
      expect(result.current.servers.servers[0]?.status).toEqual({
        state: "unavailable",
        message: `${SERVER} could not be reached.`,
      }),
    );
    expect(result.current.account.syncFailures).toEqual([]);
  });

  it("lists a new device's request and approves it", async () => {
    const { result, fake, entry } = await setUpLinked();
    fake.requests.set(entry.id, [
      signDeviceRequest({
        user_id: entry.id,
        device: TABLET.key,
        secret_key: TABLET.secret_key,
        requested_at: NOW - 7,
      }),
    ]);
    act(() => result.current.servers.syncNow());
    await waitFor(() => expect(result.current.servers.servers[0]?.device_requests).toHaveLength(1));
    const request = first(first(result.current.servers.servers).device_requests);
    expect(request).toMatchObject({ device: { name: "tablet" }, requested_at: NOW - 7 });

    await act(async () => {
      expect(await result.current.servers.approveDevice(request)).toBeNull();
    });
    await waitFor(() =>
      expect(fake.account(entry.id)?.devices.map((d) => d.device_id)).toContain(
        TABLET.key.device_id,
      ),
    );
    await waitFor(() => expect(result.current.servers.servers[0]?.device_requests).toEqual([]));
  });

  it("declines a new device's request", async () => {
    const { result, fake, entry } = await setUpLinked();
    fake.requests.set(entry.id, [
      signDeviceRequest({
        user_id: entry.id,
        device: TABLET.key,
        secret_key: TABLET.secret_key,
        requested_at: NOW,
      }),
    ]);
    act(() => result.current.servers.syncNow());
    await waitFor(() => expect(result.current.servers.servers[0]?.device_requests).toHaveLength(1));
    await act(async () => {
      expect(
        await result.current.servers.declineDevice(
          SERVER,
          first(first(result.current.servers.servers).device_requests),
        ),
      ).toBeNull();
    });
    expect(result.current.servers.servers[0]?.device_requests).toEqual([]);
    expect(fake.requests.get(entry.id)).toEqual([]);
  });

  it("unlinks a server, telling it first", async () => {
    const { result, fake, entry } = await setUpLinked();
    await act(async () => {
      expect(await result.current.servers.unlinkServer(SERVER)).toBeNull();
    });
    expect(result.current.account.account?.servers).toEqual([]);
    expect(result.current.servers.servers).toEqual([]);
    expect(fake.account(entry.id)?.servers).toEqual([]);
    expect(fake.state.session).toBeNull();
  });
});

describe("useLinkedServers and Server AI licenses", () => {
  it("reads the server user after a sync, and again when asked", async () => {
    const { result, fake, entry } = await setUpLinked();
    await waitFor(() => expect(result.current.servers.servers[0]?.server_user).toBeNull());
    expect(result.current.servers.licensed).toBe(false);

    fake.grantLicense(entry.id, "ada");
    await act(() => result.current.servers.refreshServerUser(SERVER));

    expect(result.current.servers.servers[0]?.server_user).toMatchObject({
      username: "ada",
      licensed: true,
    });
    expect(result.current.servers.licensed).toBe(true);
  });

  it("says why the server user could not be read, rather than keep an old answer", async () => {
    const { result, fake } = await setUpLinked();
    await waitFor(() => expect(result.current.servers.servers[0]?.server_user).toBeNull());
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.spyOn(fake.api, "serverUser").mockResolvedValueOnce({
      ok: false,
      status: 500,
      error: `${SERVER} answered 500.`,
    });

    await act(() => result.current.servers.refreshServerUser(SERVER));

    expect(result.current.servers.servers[0]).not.toHaveProperty("server_user");
    expect(result.current.servers.servers[0]?.server_user_error).toBe(`${SERVER} answered 500.`);
    expect(result.current.servers.licensed).toBeUndefined();
    expect(warn).toHaveBeenCalledOnce();

    // The next check that works clears it
    await act(() => result.current.servers.refreshServerUser(SERVER));
    expect(result.current.servers.servers[0]?.server_user).toBeNull();
    expect(result.current.servers.servers[0]).not.toHaveProperty("server_user_error");
    warn.mockRestore();
  });

  it("forgets the server user on logging out", async () => {
    const { result } = await setUpLinked();
    await waitFor(() => expect(result.current.servers.licensed).toBe(false));

    await act(() => result.current.servers.logOut(SERVER));

    expect(result.current.servers.servers[0]).not.toHaveProperty("server_user");
    expect(result.current.servers.licensed).toBeUndefined();
  });
});

describe("licensedOn", () => {
  const server = (server_user?: { licensed: boolean } | null) => ({
    server: SERVER,
    status: { state: "idle" as const },
    device_requests: [],
    ...(server_user !== undefined && {
      server_user:
        server_user === null
          ? null
          : { id: "su", username: "ada", licensed: server_user.licensed, licenses: [] },
    }),
  });

  it("is true once any server says so, false once all have said not", () => {
    expect(licensedOn([])).toBe(false);
    expect(licensedOn([server({ licensed: true }), server()])).toBe(true);
    expect(licensedOn([server(null), server({ licensed: false })])).toBe(false);
    expect(licensedOn([server(null), server()])).toBeUndefined();
  });
});

describe("useLinkedServers and the server AI requests go to", () => {
  it("is the one linked, unless linking it was asked not to use it", async () => {
    const { result, entry } = await setUpLinked();
    expect(result.current.servers.aiServer).toBe(SERVER);
    expect(readAiServerChoice(entry.id)).toEqual({ server: SERVER });
  });

  it("is none when the first server is linked without it, until one is chosen", async () => {
    const { result, entry } = await setUp();
    await act(async () => {
      await result.current.servers.linkServer(SERVER, "ada", { forAi: false });
    });
    await waitFor(() => expect(result.current.servers.servers).toHaveLength(1));

    expect(result.current.servers.aiServer).toBeUndefined();
    expect(readAiServerChoice(entry.id)).toEqual({ server: null });

    act(() => result.current.servers.setAiServer(SERVER));
    expect(result.current.servers.aiServer).toBe(SERVER);
    expect(readAiServerChoice(entry.id)).toEqual({ server: SERVER });
  });

  it("asks to log in again as Connect, and counts the server coming back", async () => {
    const { result, fake } = await setUpLinked();
    const before = result.current.servers.reconnections;
    await act(() => result.current.servers.logOut(SERVER));
    fake.state.session = null;

    await act(() => result.current.servers.connect(SERVER));

    expect(result.current.servers.servers[0]?.status.state).toBe("synced");
    expect(fake.state.session).not.toBeNull();
    expect(result.current.servers.reconnections).toBe(before + 1);
  });

  it("keeps why a server could not be reached until cleared, and Connect tries again", async () => {
    const { result, fake } = await setUpLinked();
    fake.state.reachable = false;
    await act(() => result.current.servers.connect(SERVER));
    expect(result.current.servers.servers[0]?.error).toBe(`${SERVER} could not be reached.`);

    act(() => result.current.servers.clearErrors());
    expect(result.current.servers.servers[0]).not.toHaveProperty("error");

    await act(() => result.current.servers.connect(SERVER));
    expect(result.current.servers.servers[0]?.error).toBe(`${SERVER} could not be reached.`);
    fake.state.reachable = true;
    await act(() => result.current.servers.connect(SERVER));
    expect(result.current.servers.servers[0]).not.toHaveProperty("error");
    expect(result.current.servers.servers[0]?.status.state).toBe("synced");
  });

  it("keeps why its AI failed through a sync, and asks for the menu", async () => {
    const { result, fake } = await setUpLinked();
    expect(result.current.servers.menuRequests).toBe(0);
    fake.state.session = null;

    act(() => result.current.servers.reportAiFailure(SERVER, "Log in to it again."));

    expect(result.current.servers.menuRequests).toBe(1);
    expect(result.current.servers.servers[0]?.ai_error).toBe("Log in to it again.");
    // It also finds out whether the server is still connected
    await waitFor(() =>
      expect(result.current.servers.servers[0]?.status).toEqual({ state: "logged_out" }),
    );
    expect(result.current.servers.servers[0]?.ai_error).toBe("Log in to it again.");
    expect(result.current.servers.servers[0]?.last_status).toEqual({ state: "logged_out" });

    act(() => result.current.servers.clearErrors());
    expect(result.current.servers.servers[0]).not.toHaveProperty("ai_error");
  });
});

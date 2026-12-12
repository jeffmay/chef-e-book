import { IDBFactory, IDBKeyRange } from "fake-indexeddb";
import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";
import { ServerUrl, testUser, testUserDoc, Username } from "@recipe-book/shared";
import type { JoinDeps } from "../../server/joinFromServer.ts";
import {
  fakeAuthenticator,
  fakeUserServer,
  FAKE_PASSKEY,
} from "../../server/__tests__/fakeUserServer.ts";
import { readUserRegistry } from "../../storage/userRegistry.ts";
import { useDeviceUsers } from "../useDeviceUsers.ts";

const CHEAP = { params: { m: 64, t: 1, p: 1 } };
const SERVER = ServerUrl.type.assert("https://sync.example.com");

beforeEach(() => {
  localStorage.clear();
  globalThis.indexedDB = new IDBFactory();
  globalThis.IDBKeyRange = IDBKeyRange;
});

describe("useDeviceUsers", () => {
  it("creates a user, switches to them and stores the list", async () => {
    const { result } = renderHook(() => useDeviceUsers());
    expect(result.current.activeUser).toBeNull();
    await act(() => result.current.createUser({ name: "Ada" }));
    expect(result.current.activeUser?.name).toBe("Ada");
    expect(readUserRegistry().active_user_id).toBe(result.current.activeUser?.id);
  });

  it("signs out, and unlocks again only with the right short password", async () => {
    const { result } = renderHook(() => useDeviceUsers());
    const ada = await act(() =>
      result.current.createUser({ name: "Ada", shortPassword: "2468", passwordOptions: CHEAP }),
    );
    act(() => result.current.signOut());
    expect(result.current.activeUser).toBeNull();

    expect(await act(() => result.current.unlockUser(ada.id))).toEqual({
      status: "password_required",
    });
    expect(await act(() => result.current.unlockUser(ada.id, "1357"))).toEqual({
      status: "wrong_password",
    });
    expect(result.current.activeUser).toBeNull();
    await act(() => result.current.unlockUser(ada.id, "2468"));
    expect(result.current.activeUser?.id).toBe(ada.id);
  });

  it("corrects a stale cache that said the user had no short password", async () => {
    const { result } = renderHook(() => useDeviceUsers());
    const ada = await act(() =>
      result.current.createUser({ name: "Ada", shortPassword: "2468", passwordOptions: CHEAP }),
    );
    act(() => {
      result.current.updateUserCache(ada.id, { has_short_password: false });
      result.current.signOut();
    });
    await act(() => result.current.unlockUser(ada.id));
    expect(result.current.users[0]?.has_short_password).toBe(true);
  });
});

describe("useDeviceUsers — joining from a server", () => {
  it("adds the joined user and switches to them", async () => {
    const fake = fakeUserServer(SERVER);
    const ada = testUser("ada", "Ada");
    fake.seed(
      ada.user_id,
      testUserDoc(ada, [
        ada.sign({ change_type: "set_username", username: Username.type.assert("ada") }),
        ada.sign({ change_type: "add_passkey", passkey: FAKE_PASSKEY }),
      ]),
    );
    const deps: JoinDeps = {
      apiFor: () => fake.api,
      authenticator: fakeAuthenticator,
      discover: async () => ({ ok: true, server: SERVER }),
    };
    const { result } = renderHook(() => useDeviceUsers(deps));
    expect(await act(() => result.current.joinUser(SERVER, "ada"))).toBeNull();
    expect(result.current.activeUser?.id).toBe(ada.user_id);
    expect(readUserRegistry().users.map((u) => u.id)).toEqual([ada.user_id]);

    act(() => result.current.signOut());
    expect(await act(() => result.current.joinUser(SERVER, "ada"))).toBe(
      "Ada is already on this device.",
    );
  });
});

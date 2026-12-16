import { IDBFactory, IDBKeyRange } from "fake-indexeddb";
import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { verifyShortPassword } from "@recipe-book/shared";
import { createDeviceUser } from "../../storage/userDatabases.ts";
import { useUserAccount } from "../useUserAccount.ts";

const CHEAP = { params: { m: 64, t: 1, p: 1 } };

beforeEach(() => {
  globalThis.indexedDB = new IDBFactory();
  globalThis.IDBKeyRange = IDBKeyRange;
});

async function renderAccount(shortPassword?: string) {
  const entry = await createDeviceUser({
    name: "Ada",
    ...(shortPassword !== undefined && { shortPassword }),
    passwordOptions: CHEAP,
  });
  const onAccountChange = vi.fn();
  const hook = renderHook(() => useUserAccount(entry, onAccountChange));
  await waitFor(() => expect(hook.result.current.account?.name).toBe("Ada"));
  return { ...hook, onAccountChange };
}

describe("useUserAccount", () => {
  it("loads the account and reports it", async () => {
    const { onAccountChange } = await renderAccount();
    expect(onAccountChange).toHaveBeenCalledWith(expect.objectContaining({ name: "Ada" }));
  });

  it("renames with a signed change, which the account and listener follow", async () => {
    const { result, onAccountChange } = await renderAccount();
    await act(() => result.current.rename("  Ada L. "));
    expect(result.current.account?.name).toBe("Ada L.");
    expect(onAccountChange).toHaveBeenLastCalledWith(expect.objectContaining({ name: "Ada L." }));
    await expect(result.current.rename(" ")).rejects.toThrow("Give the user a name.");
  });

  it("sets a first short password, then changes it only with the current one", async () => {
    const { result } = await renderAccount();
    await act(() => result.current.setShortPassword(undefined, "2468", CHEAP));
    const first = result.current.account?.short_password_hash;
    expect(first).toMatch(/^\$argon2id\$/);

    await expect(result.current.setShortPassword(undefined, "1357", CHEAP)).rejects.toThrow(
      "The current short password is not right.",
    );
    await expect(result.current.setShortPassword("0000", "1357", CHEAP)).rejects.toThrow(
      "The current short password is not right.",
    );
    expect(result.current.account?.short_password_hash).toBe(first);

    await act(() => result.current.setShortPassword("2468", "1357", CHEAP));
    expect(result.current.account?.short_password_hash).not.toBe(first);
  });

  it("checks the current short password even when asked before the account has loaded", async () => {
    const entry = await createDeviceUser({
      name: "Ada",
      shortPassword: "2468",
      passwordOptions: CHEAP,
    });
    const { result } = renderHook(() => useUserAccount(entry, vi.fn()));
    // Asked straight away, while the document is still loading from IndexedDB.
    expect(result.current.account).toBeUndefined();
    const attempt = result.current.setShortPassword(undefined, "1357", CHEAP);
    await expect(attempt).rejects.toThrow("The current short password is not right.");
    await waitFor(() => expect(result.current.account?.name).toBe("Ada"));
    expect(
      await verifyShortPassword("2468", result.current.account?.short_password_hash ?? ""),
    ).toBe(true);
  });

  it("renames once the account has loaded when asked before", async () => {
    const entry = await createDeviceUser({ name: "Ada", passwordOptions: CHEAP });
    const { result } = renderHook(() => useUserAccount(entry, vi.fn()));
    expect(result.current.account).toBeUndefined();
    await act(() => result.current.rename("Ada L."));
    await waitFor(() => expect(result.current.account?.name).toBe("Ada L."));
  });
});

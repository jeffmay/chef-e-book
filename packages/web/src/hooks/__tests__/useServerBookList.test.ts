import {
  ensureBookMeta,
  fixedId,
  RecipeBookId,
  ServerUrl,
  syncBookDoc,
  testUser,
  testUserDoc,
} from "@recipe-book/shared";
import { act, renderHook, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import * as Y from "yjs";
import { fakeUserServer } from "../../server/__tests__/fakeUserServer.ts";
import { useServerBookList, type ServerBookListDeps } from "../useServerBookList.ts";

const SERVER = ServerUrl.type.assert("https://sync.example.com");
const FAMILY = fixedId(RecipeBookId, "family");
const WORK = fixedId(RecipeBookId, "work");
const ADA = testUser("ada", "Ada");
const NONE: ReadonlySet<string> = new Set();

/** A server holding Ada's books "Family" and "Work". */
async function server() {
  const fake = fakeUserServer(SERVER);
  fake.seed(ADA.user_id, testUserDoc(ADA));
  fake.state.session = ADA.user_id;
  for (const [id, name] of [
    [FAMILY, "Family"],
    [WORK, "Work"],
  ] as const) {
    const doc = new Y.Doc();
    ensureBookMeta(doc, { id, name }, 1);
    await syncBookDoc({ api: fake.api, doc, book_id: id, user_id: ADA.user_id });
  }
  const store = vi.fn<ServerBookListDeps["store"]>().mockResolvedValue(undefined);
  const deps: ServerBookListDeps = { apiFor: () => fake.api, store };
  return { fake, deps, store };
}

describe("useServerBookList", () => {
  it("lists the user's books there that this device does not have", async () => {
    const { deps } = await server();
    const { result } = renderHook(() =>
      useServerBookList(ADA.user_id, [SERVER], new Set([WORK]), vi.fn(), deps),
    );
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.books).toEqual([
      { server: SERVER, book_id: FAMILY, name: "Family", role: "owner" },
    ]);
  });

  it("stores a book before listing and opening it", async () => {
    const { deps, store } = await server();
    const onAdded = vi.fn();
    const { result } = renderHook(() =>
      useServerBookList(ADA.user_id, [SERVER], NONE, onAdded, deps),
    );
    await waitFor(() => expect(result.current.books).toHaveLength(2));
    const family = result.current.books[0];
    if (family === undefined) throw new Error("no book");
    await act(async () => {
      expect(await result.current.download(family)).toBeNull();
    });
    expect(store).toHaveBeenCalledWith(FAMILY, expect.any(Uint8Array));
    expect(onAdded).toHaveBeenCalledWith(FAMILY, "Family");
  });

  it("does not open a book that could not be stored", async () => {
    const { deps, store } = await server();
    store.mockRejectedValue(new Error("blocked"));
    const onAdded = vi.fn();
    const { result } = renderHook(() =>
      useServerBookList(ADA.user_id, [SERVER], NONE, onAdded, deps),
    );
    await waitFor(() => expect(result.current.books).toHaveLength(2));
    const family = result.current.books[0];
    if (family === undefined) throw new Error("no book");
    await act(async () => {
      expect(await result.current.download(family)).toBe(
        "The book could not be stored here: blocked",
      );
    });
    expect(onAdded).not.toHaveBeenCalled();
  });

  it("says which server needs a login", async () => {
    const { fake, deps } = await server();
    fake.state.session = null;
    const { result } = renderHook(() =>
      useServerBookList(ADA.user_id, [SERVER], NONE, vi.fn(), deps),
    );
    await waitFor(() => expect(result.current.problems).toHaveLength(1));
    expect(result.current.problems[0]?.message).toMatch(/Log in to it/);
    expect(result.current.books).toEqual([]);
  });

  it("asks nothing with no servers linked", async () => {
    const { deps } = await server();
    const apiFor = vi.spyOn(deps, "apiFor");
    const { result } = renderHook(() =>
      useServerBookList(ADA.user_id, undefined, NONE, vi.fn(), deps),
    );
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(apiFor).not.toHaveBeenCalled();
  });
});

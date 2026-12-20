import {
  ensureBookMeta,
  fixedId,
  getBookMeta,
  RecipeBookId,
  ServerUrl,
  setBookName,
  testDevice,
  testUser,
  testUserDoc,
  type ServerUrl as ServerUrlType,
} from "@recipe-book/shared";
import { act, renderHook, waitFor } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { fakeUserServer } from "../../server/__tests__/fakeUserServer.ts";
import { useBookServerSync, type BookServerSyncDeps } from "../useBookServerSync.ts";

const SERVER = ServerUrl.type.assert("https://sync.example.com");
const BOOK = fixedId(RecipeBookId, "family");
const ADA = testUser("ada", "Ada");
const BOB = testUser("bob", "Bob", testDevice("bob", 2));

function newBook(): Y.Doc {
  const doc = new Y.Doc();
  ensureBookMeta(doc, { id: BOOK, name: "Family" }, 1_000);
  return doc;
}

function copyOf(doc: Y.Doc): Y.Doc {
  const copy = new Y.Doc();
  Y.applyUpdate(copy, Y.encodeStateAsUpdate(doc));
  return copy;
}

/** A fake server with Ada and Bob on it. */
function server() {
  const fake = fakeUserServer(SERVER);
  fake.seed(ADA.user_id, testUserDoc(ADA));
  fake.seed(BOB.user_id, testUserDoc(BOB));
  const deps: BookServerSyncDeps = {
    apiFor: () => fake.api,
    now: () => 5_000,
    debounceMs: 5,
    pollMs: 0,
  };
  return { fake, deps };
}

function render(
  doc: Y.Doc,
  userId: typeof ADA.user_id,
  deps: BookServerSyncDeps,
  linked: ServerUrlType[] = [SERVER],
) {
  return renderHook(() => useBookServerSync(doc, Promise.resolve(), BOOK, userId, linked, deps));
}

describe("useBookServerSync", () => {
  it("lists a linked server the book is not on, and puts it there", async () => {
    const { fake, deps } = server();
    fake.state.session = ADA.user_id;
    const doc = newBook();
    const { result } = render(doc, ADA.user_id, deps);
    await waitFor(() => expect(result.current.servers[0]?.on_server).toBe(false));
    expect(fake.books.has(BOOK)).toBe(false);

    await act(async () => {
      expect(await result.current.shareTo(SERVER)).toBeNull();
    });
    expect(result.current.servers[0]).toMatchObject({
      on_server: true,
      role: "owner",
      status: { state: "synced", role: "owner" },
    });
  });

  it("sends edits made here a moment later", async () => {
    const { fake, deps } = server();
    fake.state.session = ADA.user_id;
    const doc = newBook();
    const { result } = render(doc, ADA.user_id, deps);
    await act(() => result.current.shareTo(SERVER));
    act(() => setBookName(doc, "Family, renamed"));
    await waitFor(() => {
      const onServer = new Y.Doc();
      Y.applyUpdate(onServer, fake.books.get(BOOK) ?? new Uint8Array());
      expect(getBookMeta(onServer)?.name).toBe("Family, renamed");
    });
  });

  it("lets someone with no role ask for one, and an owner approve it", async () => {
    const { fake, deps } = server();
    fake.state.session = ADA.user_id;
    const adas = newBook();
    const ada = render(adas, ADA.user_id, deps);
    await act(() => ada.result.current.shareTo(SERVER));
    ada.unmount();

    // Bob is on the same device: the book (with the server's mirror) is there for him too.
    fake.state.session = BOB.user_id;
    const bobs = copyOf(adas);
    const bob = render(bobs, BOB.user_id, deps);
    await waitFor(() =>
      expect(bob.result.current.servers[0]?.status).toEqual({ state: "no_role" }),
    );
    expect(await bob.result.current.owners(SERVER)).toEqual([{ name: "Ada" }]);
    await act(async () => {
      expect(await bob.result.current.requestRole(SERVER, "editor")).toBeNull();
    });
    await waitFor(() =>
      expect(bob.result.current.servers[0]?.my_request).toMatchObject({ role: "editor" }),
    );
    bob.unmount();

    fake.state.session = ADA.user_id;
    const owner = render(adas, ADA.user_id, deps);
    await waitFor(() => expect(owner.result.current.pendingRequests).toBe(1));
    const request = Object.values(owner.result.current.servers[0]?.access?.requests ?? {})[0];
    if (request === undefined) throw new Error("no request");
    await act(async () => {
      expect(await owner.result.current.approve(SERVER, request.id, "editor")).toBeNull();
    });
    expect(owner.result.current.pendingRequests).toBe(0);
    owner.unmount();

    fake.state.session = BOB.user_id;
    const editor = render(bobs, BOB.user_id, deps);
    await waitFor(() => expect(editor.result.current.servers[0]?.role).toBe("editor"));
  });

  it("withdraws or declines a request", async () => {
    const { fake, deps } = server();
    fake.state.session = ADA.user_id;
    const adas = newBook();
    const ada = render(adas, ADA.user_id, deps);
    await act(() => ada.result.current.shareTo(SERVER));
    ada.unmount();
    fake.state.session = BOB.user_id;
    const bob = render(copyOf(adas), BOB.user_id, deps);
    await waitFor(() => expect(bob.result.current.servers[0]?.status.state).toBe("no_role"));
    await act(() => bob.result.current.requestRole(SERVER, "viewer"));
    const mine = bob.result.current.servers[0]?.my_request;
    if (mine === undefined) throw new Error("no request");
    await act(async () => {
      expect(await bob.result.current.withdrawRequest(SERVER, mine.id)).toBeNull();
    });
    expect(Object.keys(fake.access.get(BOOK)?.requests ?? {})).toEqual([]);
  });

  it("says when the user is logged out, and syncs only servers the book is on", async () => {
    const { fake, deps } = server();
    fake.state.session = ADA.user_id;
    const doc = newBook();
    const first = render(doc, ADA.user_id, deps);
    await act(() => first.result.current.shareTo(SERVER));
    first.unmount();
    fake.state.session = null;
    const { result } = render(doc, ADA.user_id, deps);
    await waitFor(() => expect(result.current.servers[0]?.status).toEqual({ state: "logged_out" }));
    expect(await result.current.shareTo(SERVER)).toBe(
      "Log in to that server first (on the Servers page).",
    );
  });

  it("lists nothing when no server is linked", async () => {
    const { deps } = server();
    const { result } = render(newBook(), ADA.user_id, deps, []);
    await waitFor(() => expect(result.current.servers).toEqual([]));
    expect(result.current.pendingRequests).toBe(0);
  });
});

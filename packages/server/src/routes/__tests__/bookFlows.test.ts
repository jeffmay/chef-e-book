import {
  createUserServerApi,
  ensureBookMeta,
  fetchServerBook,
  fixedId,
  getBookMeta,
  linkServer,
  RecipeBookId,
  ServerUrl,
  setBookName,
  syncBookDoc,
  testDevice,
  testUser,
  testUserDoc,
  type AccountChange,
  type PasskeyAuthenticator,
  type TestUser,
} from "@recipe-book/shared";
import type { ReadonlyDeep } from "type-fest";
import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { SoftAuthenticator } from "../../testing/softAuthenticator.ts";
import {
  CLIENT_ID,
  createTestServer,
  ISSUER,
  RP_ID,
  WEB_ORIGIN,
  type TestServer,
} from "../../testing/testServer.ts";
import { testTransport } from "../../testing/testTransport.ts";

const ADA = testUser("ada", "Ada");
const BOB = testUser("bob", "Bob", testDevice("bob", 2));
const BOOK = fixedId(RecipeBookId, "family");

/** A user in their own browser, joined to `server` (at `url`). */
async function member(server: TestServer, user: TestUser, username: string, url = ISSUER) {
  const soft = new SoftAuthenticator(RP_ID, WEB_ORIGIN);
  const authenticator: PasskeyAuthenticator = {
    create: async (options) => soft.register({ challenge: String(options["challenge"]) }),
    get: async (options) => soft.authenticate({ challenge: String(options["challenge"]) }),
  };
  const api = createUserServerApi({
    server: url,
    clientId: CLIENT_ID,
    transport: testTransport(server),
    userId: user.user_id,
  });
  const linked = await linkServer({
    api,
    authenticator,
    sign: async (changes: ReadonlyDeep<AccountChange[]>) => changes.map((c) => user.sign(c)),
    doc: testUserDoc(user),
    user_id: user.user_id,
    username,
  });
  if (!linked.ok) throw new Error(linked.message);
  return api;
}

function newBook(name: string): Y.Doc {
  const doc = new Y.Doc();
  ensureBookMeta(doc, { id: BOOK, name }, 1_000);
  return doc;
}

/** A copy of `doc`, as another device holding the same book would have. */
function copyOf(doc: Y.Doc): Y.Doc {
  const copy = new Y.Doc();
  Y.applyUpdate(copy, Y.encodeStateAsUpdate(doc));
  return copy;
}

describe("syncing books", () => {
  it("makes the first to sync a book its owner, and brings it to their other devices", async () => {
    const server = createTestServer();
    const ada = await member(server, ADA, "ada");
    const laptop = newBook("Family");
    expect(
      await syncBookDoc({ api: ada, doc: laptop, book_id: BOOK, user_id: ADA.user_id }),
    ).toEqual({ status: "synced", role: "owner" });
    expect(await ada.listBooks()).toEqual({
      ok: true,
      value: { books: [{ book_id: BOOK, role: "owner", name: "Family" }] },
    });

    const fetched = await fetchServerBook(ada, BOOK);
    if (!fetched.ok) throw new Error(fetched.message);
    const tablet = new Y.Doc();
    Y.applyUpdate(tablet, fetched.update);
    expect(getBookMeta(tablet)?.name).toBe("Family");
  });

  it("lets a device member with no role ask for one, and an owner approve it", async () => {
    const server = createTestServer();
    const ada = await member(server, ADA, "ada");
    const bob = await member(server, BOB, "bob");
    const adas = newBook("Family");
    await syncBookDoc({ api: ada, doc: adas, book_id: BOOK, user_id: ADA.user_id });

    // Bob sees the book on the device they share, but has no role on it on the server.
    const bobs = copyOf(adas);
    expect(await syncBookDoc({ api: bob, doc: bobs, book_id: BOOK, user_id: BOB.user_id })).toEqual(
      {
        status: "no_role",
      },
    );
    expect(await bob.bookOwners(BOOK)).toMatchObject({
      ok: true,
      value: { owners: [{ user_id: ADA.user_id, name: "Ada", username: "ada" }] },
    });
    expect(await bob.requestRole(BOOK, "editor")).toMatchObject({
      ok: true,
      value: { user_id: BOB.user_id, role: "editor" },
    });

    // The request reaches Ada through the server, and through the book's mirror on her next sync.
    const access = await ada.bookAccess(BOOK);
    if (!access.ok) throw new Error(access.error);
    const [request] = access.value.requests;
    expect(request).toMatchObject({ user_id: BOB.user_id, user_name: "Bob", role: "editor" });
    if (request === undefined) throw new Error("no request");
    expect(await ada.approveRequest(BOOK, request.id)).toEqual({ ok: true, value: null });

    expect(await syncBookDoc({ api: bob, doc: bobs, book_id: BOOK, user_id: BOB.user_id })).toEqual(
      {
        status: "synced",
        role: "editor",
      },
    );
    setBookName(bobs, "Family (Bob's)");
    await syncBookDoc({ api: bob, doc: bobs, book_id: BOOK, user_id: BOB.user_id });
    await syncBookDoc({ api: ada, doc: adas, book_id: BOOK, user_id: ADA.user_id });
    expect(getBookMeta(adas)?.name).toBe("Family (Bob's)");
  });

  it("never sends a viewer's changes, and still brings them the book", async () => {
    const server = createTestServer();
    const ada = await member(server, ADA, "ada");
    const bob = await member(server, BOB, "bob");
    const adas = newBook("Family");
    await syncBookDoc({ api: ada, doc: adas, book_id: BOOK, user_id: ADA.user_id });
    await bob.requestRole(BOOK, "viewer");
    const access = await ada.bookAccess(BOOK);
    if (!access.ok || access.value.requests[0] === undefined) throw new Error("no request");
    await ada.approveRequest(BOOK, access.value.requests[0].id);

    const bobs = copyOf(adas);
    setBookName(bobs, "Mine now");
    // Bob's copy does not yet know he is a viewer: the 403 is told apart by asking again.
    expect(await syncBookDoc({ api: bob, doc: bobs, book_id: BOOK, user_id: BOB.user_id })).toEqual(
      {
        status: "synced",
        role: "viewer",
      },
    );
    setBookName(adas, "Family, renamed");
    await syncBookDoc({ api: ada, doc: adas, book_id: BOOK, user_id: ADA.user_id });
    expect(await syncBookDoc({ api: bob, doc: bobs, book_id: BOOK, user_id: BOB.user_id })).toEqual(
      {
        status: "synced",
        role: "viewer",
      },
    );
    const fetched = await fetchServerBook(ada, BOOK);
    if (!fetched.ok) throw new Error(fetched.message);
    const onServer = new Y.Doc();
    Y.applyUpdate(onServer, fetched.update);
    expect(getBookMeta(onServer)?.name).toBe("Family, renamed");
  });

  it("syncs one book with two servers", async () => {
    const other = ServerUrl.type.assert("https://other.example.com");
    const first = createTestServer();
    const second = createTestServer({ PUBLIC_URL: other });
    const atFirst = await member(first, ADA, "ada");
    const atSecond = await member(second, ADA, "ada", other);
    const book = newBook("Family");
    for (let round = 0; round < 2; round++) {
      expect(
        await syncBookDoc({ api: atFirst, doc: book, book_id: BOOK, user_id: ADA.user_id }),
      ).toEqual({
        status: "synced",
        role: "owner",
      });
      expect(
        await syncBookDoc({ api: atSecond, doc: book, book_id: BOOK, user_id: ADA.user_id }),
      ).toEqual({
        status: "synced",
        role: "owner",
      });
    }
  });

  it("asks to log in again when there is no session", async () => {
    const server = createTestServer();
    const api = createUserServerApi({
      server: ISSUER,
      clientId: CLIENT_ID,
      transport: testTransport(server),
    });
    expect(
      await syncBookDoc({ api, doc: newBook("Family"), book_id: BOOK, user_id: ADA.user_id }),
    ).toEqual({ status: "logged_out" });
    expect(await fetchServerBook(api, BOOK)).toMatchObject({ ok: false });
  });
});

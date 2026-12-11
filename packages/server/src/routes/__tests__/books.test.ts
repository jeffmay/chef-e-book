import {
  readBookAccessMirror,
  setBookName,
  testUser,
  ensureBookMeta,
  RecipeBookId,
  fixedId,
} from "@recipe-book/shared";
import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import {
  asUser,
  createTestServer,
  ISSUER,
  signUp,
  syncBook,
  type SignedIn,
  type TestServer,
} from "../../testing/testServer.ts";

const BOOK = fixedId(RecipeBookId, "book-1");

async function setup() {
  const server = createTestServer();
  const ada = await signUp(server, testUser("ada", "Ada"), "ada");
  const bob = await signUp(server, testUser("bob", "Bob"), "bob");
  const doc = new Y.Doc();
  ensureBookMeta(doc, { id: BOOK, name: "Family Recipes" });
  await syncBook(server, ada, BOOK, doc).expect(200);
  return { server, ada, bob };
}

function requestRole(server: TestServer, who: SignedIn, role: string) {
  return asUser(server, who, "post", `/books/${BOOK}/requests`).send({ role });
}

describe("access requests", () => {
  it("lists the owners to anyone logged in", async () => {
    const { server, ada, bob } = await setup();
    const res = await asUser(server, bob, "get", `/books/${BOOK}/owners`).expect(200);
    expect(res.body.owners).toEqual([{ user_id: ada.user.user_id, name: "Ada", username: "ada" }]);
  });

  it("goes from request to approval, mirrored into the book at each step", async () => {
    const { server, ada, bob } = await setup();
    const asked = await requestRole(server, bob, "editor").expect(201);
    expect(asked.body).toMatchObject({
      user_id: bob.user.user_id,
      user_name: "Bob",
      role: "editor",
    });

    // The owner sees the request on their next sync.
    const synced = await syncBook(server, ada, BOOK).expect(200);
    const copy = new Y.Doc();
    Y.applyUpdate(copy, Buffer.from(synced.body.update, "base64"));
    expect(Object.values(readBookAccessMirror(copy, ISSUER)?.requests ?? {})).toHaveLength(1);

    const access = await asUser(server, ada, "get", `/books/${BOOK}/access`).expect(200);
    expect(access.body.requests).toHaveLength(1);

    await asUser(server, ada, "post", `/books/${BOOK}/requests/${asked.body.id}/approve`)
      .send({})
      .expect(200);
    const bobSync = await syncBook(server, bob, BOOK).expect(200);
    expect(bobSync.body.role).toBe("editor");
    const after = new Y.Doc();
    Y.applyUpdate(after, Buffer.from(bobSync.body.update, "base64"));
    const mirror = readBookAccessMirror(after, ISSUER);
    expect(mirror?.requests).toEqual({});
    expect(mirror?.members[bob.user.user_id]).toMatchObject({
      role: "editor",
      added_by: ada.user.user_id,
    });
  });

  it("lets an owner grant a different role than was asked", async () => {
    const { server, ada, bob } = await setup();
    const asked = await requestRole(server, bob, "owner").expect(201);
    await asUser(server, ada, "post", `/books/${BOOK}/requests/${asked.body.id}/approve`)
      .send({ role: "viewer" })
      .expect(200);
    expect((await syncBook(server, bob, BOOK).expect(200)).body.role).toBe("viewer");
  });

  it("keeps one request per user, the latest", async () => {
    const { server, ada, bob } = await setup();
    await requestRole(server, bob, "viewer").expect(201);
    await requestRole(server, bob, "editor").expect(201);
    const access = await asUser(server, ada, "get", `/books/${BOOK}/access`).expect(200);
    expect(access.body.requests.map((r: { role: string }) => r.role)).toEqual(["editor"]);
  });

  it("refuses a request for the role the user already has", async () => {
    const { server, ada } = await setup();
    const res = await requestRole(server, ada, "owner").expect(409);
    expect(res.body.error).toBe("You are already an owner of this book.");
  });

  it("only lets owners approve", async () => {
    const { server, bob } = await setup();
    const asked = await requestRole(server, bob, "owner").expect(201);
    await asUser(server, bob, "post", `/books/${BOOK}/requests/${asked.body.id}/approve`)
      .send({})
      .expect(403);
  });

  it("lets the requester withdraw and an owner decline, but nobody else", async () => {
    const { server, ada, bob } = await setup();
    const carol = await signUp(server, testUser("carol", "Carol"), "carol");
    const asked = await requestRole(server, bob, "viewer").expect(201);
    await asUser(server, carol, "delete", `/books/${BOOK}/requests/${asked.body.id}`).expect(403);
    await asUser(server, bob, "delete", `/books/${BOOK}/requests/${asked.body.id}`).expect(200);
    const again = await requestRole(server, bob, "viewer").expect(201);
    await asUser(server, ada, "delete", `/books/${BOOK}/requests/${again.body.id}`).expect(200);
    await asUser(server, ada, "delete", `/books/${BOOK}/requests/${again.body.id}`).expect(404);
  });

  it("answers 404 for a book this server does not have", async () => {
    const { server, bob } = await setup();
    await asUser(server, bob, "post", "/books/nope/requests").send({ role: "viewer" }).expect(404);
    await asUser(server, bob, "get", "/books/nope/owners").expect(404);
    await asUser(server, bob, "get", `/books/${BOOK}/access`).expect(404);
  });

  it("refuses an id that could name a path", async () => {
    const { server, bob } = await setup();
    await asUser(server, bob, "get", "/books/..%2Fx/owners").expect(400);
  });
});

describe("members", () => {
  async function withEditor() {
    const ctx = await setup();
    const asked = await requestRole(ctx.server, ctx.bob, "editor").expect(201);
    await asUser(ctx.server, ctx.ada, "post", `/books/${BOOK}/requests/${asked.body.id}/approve`)
      .send({})
      .expect(200);
    return ctx;
  }

  it("lets an owner change a role and remove a member", async () => {
    const { server, ada, bob } = await withEditor();
    await asUser(server, ada, "put", `/books/${BOOK}/members/${bob.user.user_id}`)
      .send({ role: "viewer" })
      .expect(200);
    expect((await syncBook(server, bob, BOOK).expect(200)).body.role).toBe("viewer");
    await asUser(server, ada, "delete", `/books/${BOOK}/members/${bob.user.user_id}`).expect(200);
    await syncBook(server, bob, BOOK).expect(403);
  });

  it("lets a member leave, but not change their own role", async () => {
    const { server, bob } = await withEditor();
    await asUser(server, bob, "put", `/books/${BOOK}/members/${bob.user.user_id}`)
      .send({ role: "owner" })
      .expect(403);
    await asUser(server, bob, "delete", `/books/${BOOK}/members/${bob.user.user_id}`).expect(200);
  });

  it("never leaves a book without an owner", async () => {
    const { server, ada } = await withEditor();
    const demote = await asUser(server, ada, "put", `/books/${BOOK}/members/${ada.user.user_id}`)
      .send({ role: "editor" })
      .expect(409);
    expect(demote.body.error).toBe("A book needs at least one owner.");
    await asUser(server, ada, "delete", `/books/${BOOK}/members/${ada.user.user_id}`).expect(409);
  });
});

describe("GET /books", () => {
  it("lists the books the user has a role on, with their names", async () => {
    const { server, ada, bob } = await setup();
    const doc = new Y.Doc();
    const other = fixedId(RecipeBookId, "book-2");
    ensureBookMeta(doc, { id: other, name: "Draft" });
    setBookName(doc, "Drafts");
    await syncBook(server, ada, other, doc).expect(200);
    const res = await asUser(server, ada, "get", "/books").expect(200);
    expect(res.body.books).toEqual([
      { book_id: BOOK, role: "owner", name: "Family Recipes" },
      { book_id: other, role: "owner", name: "Drafts" },
    ]);
    expect((await asUser(server, bob, "get", "/books").expect(200)).body.books).toEqual([]);
  });

  it("drops a book once the user is removed from it", async () => {
    const { server, ada, bob } = await setup();
    const asked = await requestRole(server, bob, "viewer").expect(201);
    await asUser(server, ada, "post", `/books/${BOOK}/requests/${asked.body.id}/approve`)
      .send({})
      .expect(200);
    expect((await asUser(server, bob, "get", "/books").expect(200)).body.books).toHaveLength(1);
    await asUser(server, ada, "delete", `/books/${BOOK}/members/${bob.user.user_id}`).expect(200);
    expect((await asUser(server, bob, "get", "/books").expect(200)).body.books).toEqual([]);
  });
});

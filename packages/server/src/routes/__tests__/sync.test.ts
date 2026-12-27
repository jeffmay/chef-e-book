import { getBookAccessYmap, readBookAccessMirror, testUser } from "@recipe-book/shared";
import request from "supertest";
import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import {
  asUser,
  createTestServer,
  ISSUER,
  signUp,
  syncBook,
  type TestServer,
  WEB_ORIGIN,
} from "../../testing/testServer.ts";

function docWithText(text: string): Y.Doc {
  const doc = new Y.Doc();
  doc.getText("test").insert(0, text);
  return doc;
}

function decode(update: string): Y.Doc {
  const doc = new Y.Doc();
  Y.applyUpdate(doc, Buffer.from(update, "base64"));
  return doc;
}

async function twoUsers(server: TestServer) {
  return {
    ada: await signUp(server, testUser("ada", "Ada"), "ada"),
    bob: await signUp(server, testUser("bob", "Bob"), "bob"),
  };
}

describe("POST /sync", () => {
  it("requires a token", async () => {
    const server = createTestServer();
    await request(server.app).post("/sync").send({ book_id: "book-1" }).expect(401);
  });

  it("makes the first user to sync a book its owner and returns the merged state", async () => {
    const server = createTestServer();
    const { ada } = await twoUsers(server);
    const res = await syncBook(server, ada, "book-1", docWithText("hello")).expect(200);
    expect(res.body.role).toBe("owner");
    const copy = decode(res.body.update);
    expect(copy.getText("test").toString()).toBe("hello");
    expect(readBookAccessMirror(copy, ISSUER)?.members[ada.user.user_id]?.role).toBe("owner");
  });

  it("persists state across syncs", async () => {
    const server = createTestServer();
    const { ada } = await twoUsers(server);
    await syncBook(server, ada, "book-1", docWithText("hello")).expect(200);
    const stored = await server.stores.books.load("book-1");
    expect(stored).not.toBeNull();
    const res = await syncBook(server, ada, "book-1").expect(200);
    expect(decode(res.body.update).getText("test").toString()).toBe("hello");
  });

  it("refuses a user with no role on the book", async () => {
    const server = createTestServer();
    const { ada, bob } = await twoUsers(server);
    await syncBook(server, ada, "book-1", docWithText("secret")).expect(200);
    const res = await syncBook(server, bob, "book-1").expect(403);
    expect(res.body.error).toBe("You have no role on this book here. Ask an owner for one.");
  });

  it("lets a viewer read but refuses any change they send", async () => {
    const server = createTestServer();
    const { ada, bob } = await twoUsers(server);
    await syncBook(server, ada, "book-1", docWithText("hello")).expect(200);
    const request = await server.books.requestAccess("book-1", bob.user.user_id, "Bob", "viewer");
    if (!request.ok) throw new Error(request.reason);
    await server.books.approve("book-1", ada.user.user_id, request.value.id, undefined);

    const read = await syncBook(server, bob, "book-1").expect(200);
    expect(read.body.role).toBe("viewer");
    const copy = decode(read.body.update);
    // Sending back exactly what it has is not a change.
    await syncBook(server, bob, "book-1", copy).expect(200);
    copy.getText("test").insert(5, " world");
    const write = await syncBook(server, bob, "book-1", copy).expect(403);
    expect(write.body.error).toBe("a viewer cannot change this book");
    // Deleting counts as a change too.
    const deleting = decode(read.body.update);
    deleting.getText("test").delete(0, 1);
    await syncBook(server, bob, "book-1", deleting).expect(403);
  });

  it("lets an editor write", async () => {
    const server = createTestServer();
    const { ada, bob } = await twoUsers(server);
    await syncBook(server, ada, "book-1", docWithText("hello")).expect(200);
    const request = await server.books.requestAccess("book-1", bob.user.user_id, "Bob", "editor");
    if (!request.ok) throw new Error(request.reason);
    await server.books.approve("book-1", ada.user.user_id, request.value.id, undefined);
    const copy = decode((await syncBook(server, bob, "book-1").expect(200)).body.update);
    copy.getText("test").insert(5, "!");
    const res = await syncBook(server, bob, "book-1", copy).expect(200);
    expect(decode(res.body.update).getText("test").toString()).toBe("hello!");
  });

  it("refuses any client change to the mirrored access lists, even an owner's", async () => {
    const server = createTestServer();
    const { ada, bob } = await twoUsers(server);
    const copy = decode(
      (await syncBook(server, ada, "book-1", docWithText("x")).expect(200)).body.update,
    );
    getBookAccessYmap(copy).set(ISSUER, {
      members: { [bob.user.user_id]: { role: "owner", added_at: 1 } },
      requests: {},
      updated_at: 1,
    });
    const res = await syncBook(server, ada, "book-1", copy).expect(403);
    expect(res.body.error).toBe("only the server may change who has access");
  });

  it.each([
    [{}, "book_id must be a string (was missing)"],
    [{ book_id: "" }, "book_id must be non-empty"],
    [{ book_id: "../../etc" }, "book_id must be an id of letters, digits, _ or -"],
  ])("returns 400 for %j", async (body, error) => {
    const server = createTestServer();
    const { ada } = await twoUsers(server);
    const res = await asUser(server, ada, "post", "/sync").send(body);
    expect(res.status).toBe(400);
    expect(res.body).toMatchObject({ error });
  });

  it("returns 400 for an update that cannot be applied", async () => {
    const server = createTestServer();
    const { ada } = await twoUsers(server);
    await syncBook(server, ada, "book-1", docWithText("x")).expect(200);
    const res = await asUser(server, ada, "post", "/sync").send({
      book_id: "book-1",
      update: "////",
    });
    expect(res.status).toBe(400);
  });
});

describe("the request body", () => {
  it("answers 400 for JSON that does not parse", async () => {
    const server = createTestServer();
    const { ada } = await twoUsers(server);
    const res = await request(server.app)
      .post("/sync")
      .set("Cookie", ada.cookie)
      .set("Origin", WEB_ORIGIN)
      .set("Content-Type", "application/json")
      .send("{oops")
      .expect(400);
    expect(res.body.error).toContain("not valid JSON");
  });

  it("answers 400 with the reason for a body that does not fit", async () => {
    const server = createTestServer();
    const { ada } = await twoUsers(server);
    await syncBook(server, ada, "not/an/id").expect(400);
  });

  it("serves a path with or without its trailing slash", async () => {
    const server = createTestServer();
    const { ada } = await twoUsers(server);
    await request(server.app).get("/books/").set("Cookie", ada.cookie).expect(200);
    await request(server.app).get("/books").set("Cookie", ada.cookie).expect(200);
  });
});

describe("a token for the wrong user", () => {
  it("is refused on every moved route", async () => {
    const server = createTestServer();
    const { ada } = await twoUsers(server);
    for (const path of ["/users/me", "/books"]) {
      await request(server.app)
        .get(path)
        .set("Cookie", ada.cookie)
        .set("X-Chefe-User", "someone-else")
        .expect(401);
    }
  });
});

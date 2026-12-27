import { testUser, type UserId } from "@recipe-book/shared";
import { type } from "arktype";
import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { issueAccessToken } from "../../auth/jwt.ts";
import { VerifyKeyRing } from "../../auth/verifyKeys.ts";
import { createMemoryCoordination } from "../../coordination/coordination.ts";
import {
  createTestServer,
  ISSUER,
  signUp,
  syncBook,
  WEB_ORIGIN,
} from "../../testing/testServer.ts";
import { createSyncApp } from "../createSyncApp.ts";

/**
 * The Node server and the edge app are two programs over one set of stores, so they must agree on
 * every key and format. Here they share a server's stores and locks, as the real two share Blobs.
 */
async function nodeAndEdge() {
  const coordination = createMemoryCoordination();
  const node = createTestServer({}, { coordination });
  const ada = await signUp(node, testUser("ada", "Ada"), "ada");
  const bob = await signUp(node, testUser("bob", "Bob"), "bob");
  // What the edge has: the public half of the ring only
  const publicKeys = new VerifyKeyRing(
    node.ring.keys.map(({ kid, public_key, created_at }) => ({ kid, public_key, created_at })),
  );
  const { app: edge } = createSyncApp({
    issuer: ISSUER,
    corsOrigins: [WEB_ORIGIN],
    stores: node.stores,
    ring: () => publicKeys,
    coordination,
    now: () => node.clock.now,
  });
  const edgeAs = (userId: UserId) => ({
    authorization: `Bearer ${
      issueAccessToken(node.ring, {
        issuer: ISSUER,
        user_id: userId,
        ttl_seconds: 3600,
        now: node.clock.now,
      }).token
    }`,
    "content-type": "application/json",
  });
  return { node, edge, edgeAs, ada, bob };
}

const SyncAnswer = type({ update: "string", role: "string" });

function docWithText(text: string): Y.Doc {
  const doc = new Y.Doc();
  doc.getText("test").insert(0, text);
  return doc;
}

describe("the Node server and the edge app over the same stores", () => {
  it("serve a book the other wrote, with the same role", async () => {
    const { node, edge, edgeAs, ada } = await nodeAndEdge();
    await syncBook(node, ada, "book-1", docWithText("from node")).expect(200);

    const res = await edge.request("/sync", {
      method: "POST",
      headers: edgeAs(ada.user.user_id),
      body: JSON.stringify({ book_id: "book-1" }),
    });
    expect(res.status).toBe(200);
    const answer = SyncAnswer.assert(await res.json());
    expect(answer.role).toBe("owner");
    const doc = new Y.Doc();
    Y.applyUpdate(doc, Buffer.from(answer.update, "base64"));
    expect(doc.getText("test").toString()).toBe("from node");

    // And the other way: the edge writes, the Node server reads
    const written = docWithText("from node and edge");
    await edge.request("/sync", {
      method: "POST",
      headers: edgeAs(ada.user.user_id),
      body: JSON.stringify({
        book_id: "book-1",
        update: Buffer.from(Y.encodeStateAsUpdate(written)).toString("base64"),
      }),
    });
    const back = await syncBook(node, ada, "book-1").expect(200);
    const merged = new Y.Doc();
    Y.applyUpdate(merged, Buffer.from(back.body.update, "base64"));
    expect(merged.getText("test").toString()).toContain("from node");
  });

  it("list the same books, and the edge names owners from the accounts the Node server wrote", async () => {
    const { node, edge, edgeAs, ada, bob } = await nodeAndEdge();
    await syncBook(node, ada, "book-1", docWithText("x")).expect(200);

    const list = await edge.request("/books", { headers: edgeAs(ada.user.user_id) });
    expect(await list.json()).toEqual({
      books: [{ book_id: "book-1", role: "owner", name: null }],
    });
    const owners = await edge.request("/books/book-1/owners", {
      headers: edgeAs(bob.user.user_id),
    });
    expect(await owners.json()).toEqual({
      owners: [{ user_id: ada.user.user_id, name: "Ada", username: "ada" }],
    });
  });

  it("agree on an access request made on one and approved on the other", async () => {
    const { node, edge, edgeAs, ada, bob } = await nodeAndEdge();
    await syncBook(node, ada, "book-1", docWithText("x")).expect(200);

    const asked = await edge.request("/books/book-1/requests", {
      method: "POST",
      headers: edgeAs(bob.user.user_id),
      body: JSON.stringify({ role: "editor" }),
    });
    expect(asked.status).toBe(201);
    const { id } = type({ id: "string" }).assert(await asked.json());
    // The Node server sees the request, under the name the edge read from bob's account
    const seen = await node.books.accessOf("book-1");
    expect(seen?.requests[id]?.user_name).toBe("Bob");

    await node.books.approve("book-1", ada.user.user_id, id, undefined);
    const synced = await edge.request("/sync", {
      method: "POST",
      headers: edgeAs(bob.user.user_id),
      body: JSON.stringify({ book_id: "book-1" }),
    });
    expect(SyncAnswer.assert(await synced.json()).role).toBe("editor");
  });
});

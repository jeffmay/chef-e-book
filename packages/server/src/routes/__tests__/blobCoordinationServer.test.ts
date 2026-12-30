import { testUser } from "@recipe-book/shared";
import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { createBlobCoordination } from "../../coordination/blobs/blobCoordination.ts";
import { createBlobsVersionedStore } from "../../coordination/blobs/versionedStore.ts";
import { FakeBlobs } from "../../testing/fakeBlobs.ts";
import { asUser, createTestServer, signUp, syncBook } from "../../testing/testServer.ts";

describe("the server on Blob-backed coordination", () => {
  it("joins, logs in, syncs a book and shares it, as it does in memory", async () => {
    const blobs = new FakeBlobs({ yields: 2 });
    const coordination = createBlobCoordination(createBlobsVersionedStore(blobs), {
      lock: { pollMs: 1 },
    });
    const server = createTestServer({}, { coordination });
    const ada = await signUp(server, testUser("ada", "Ada"), "ada");
    const bob = await signUp(server, testUser("bob", "Bob"), "bob");

    const doc = new Y.Doc();
    doc.getText("test").insert(0, "hello");
    const synced = await syncBook(server, ada, "book-1", doc).expect(200);
    expect(synced.body.role).toBe("owner");

    const asked = await asUser(server, bob, "post", "/books/book-1/requests")
      .send({ role: "viewer" })
      .expect(201);
    await asUser(server, ada, "post", `/books/book-1/requests/${asked.body.id}/approve`)
      .send({})
      .expect(200);
    const mine = await asUser(server, bob, "get", "/books").expect(200);
    expect(mine.body.books).toMatchObject([{ book_id: "book-1", role: "viewer" }]);

    // The server's locks, challenges and codes all went through Blobs, and nothing was left held
    expect(blobs.entries.size).toBeGreaterThan(0);
    expect(blobs.sets.every((set) => set.key.length > 0)).toBe(true);
    const leases = [...blobs.entries].filter(([key]) => key.startsWith("lock-"));
    expect(leases.length).toBeGreaterThan(0);
    for (const [key] of leases) expect(blobs.text(key)).toContain('expires_at\\":0');
  });
});

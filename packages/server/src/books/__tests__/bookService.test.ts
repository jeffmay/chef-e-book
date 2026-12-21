import {
  fixedId,
  readBookAccessMirror,
  ServerUrl,
  UserId,
  type BookRole,
} from "@recipe-book/shared";
import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { createMemoryCoordination } from "../../coordination/coordination.ts";
import { NetlifyBlobStore } from "../../storage/netlifyBlobs.ts";
import { FakeBlobs } from "../../testing/fakeBlobs.ts";
import { BookAccessRepository } from "../bookAccessRepository.ts";
import { BookService } from "../bookService.ts";

const SERVER = ServerUrl.type.assert("https://sync.example.com");
const BOOK = "notes";

/**
 * Several "instances" of the book service over the same Blobs service. Each has its own locks, as
 * separate functions do, so what keeps the access list right is compare-and-swap, not a lock.
 */
function instances(count: number) {
  const blobs = new FakeBlobs({ yields: 3 });
  // Netlify keeps each store apart; the fake is one service, so these are two
  const books = new NetlifyBlobStore("site", "chefe-books", "book-", new FakeBlobs({ yields: 3 }));
  const access = new NetlifyBlobStore("site", "chefe-book_access", "", blobs);
  const services = Array.from(
    { length: count },
    () =>
      new BookService(
        books,
        new BookAccessRepository(access),
        SERVER,
        Date.now,
        createMemoryCoordination().locks("books"),
      ),
  );
  const at = (i: number): BookService => {
    const service = services[i % services.length];
    if (service === undefined) throw new Error("No instances");
    return service;
  };
  return { at, blobs };
}

const people = (count: number) =>
  Array.from({ length: count }, (_, i) => fixedId(UserId, `person-${i}`));

describe("BookService across instances", () => {
  it("makes exactly one of several first syncers the owner", async () => {
    const { at } = instances(3);
    const who = people(5);
    const results = await Promise.all(who.map((id, i) => at(i).sync(BOOK, id, undefined)));
    expect(results.filter((r) => r.ok)).toHaveLength(1);
    expect(results.filter((r) => !r.ok).every((r) => !r.ok && r.status === 403)).toBe(true);
    const access = await at(0).accessOf(BOOK);
    expect(Object.keys(access?.members ?? {})).toEqual([who[results.findIndex((r) => r.ok)]]);
  });

  it("keeps every request when several users ask at once through different instances", async () => {
    const { at } = instances(3);
    const [owner = fixedId(UserId, "owner"), ...askers] = people(9);
    await at(0).sync(BOOK, owner, undefined);
    const results = await Promise.all(
      askers.map((id, i) => at(i).requestAccess(BOOK, id, `Person ${i}`, "viewer")),
    );
    expect(results.every((r) => r.ok)).toBe(true);
    const access = await at(1).accessOf(BOOK);
    expect(
      Object.values(access?.requests ?? {})
        .map((r) => r.user_id)
        .sort(),
    ).toEqual([...askers].sort());
  });

  it("keeps every approval when an owner approves many requests at once, and mirrors the result", async () => {
    const { at } = instances(3);
    const [owner = fixedId(UserId, "owner"), ...askers] = people(7);
    await at(0).sync(BOOK, owner, undefined);
    const asked = await Promise.all(
      askers.map((id, i) => at(i).requestAccess(BOOK, id, `Person ${i}`, "editor")),
    );
    const ids = asked.flatMap((r) => (r.ok ? [r.value.id] : []));
    expect(ids).toHaveLength(askers.length);
    await Promise.all(ids.map((id, i) => at(i + 1).approve(BOOK, owner, id, undefined)));

    const access = await at(0).accessOf(BOOK);
    expect(Object.keys(access?.members ?? {}).sort()).toEqual([owner, ...askers].sort());
    expect(access?.requests).toEqual({});
    // The mirror in the book document ends up as the list is, whichever change mirrored last
    const synced = await at(2).sync(BOOK, owner, undefined);
    if (!synced.ok) throw new Error(`Sync refused: ${synced.reason}`);
    const doc = new Y.Doc();
    Y.applyUpdate(doc, synced.state);
    expect(Object.keys(readBookAccessMirror(doc, SERVER)?.members ?? {}).sort()).toEqual(
      [owner, ...askers].sort(),
    );
  });

  it("never leaves a book without an owner when two owners demote each other at once", async () => {
    const { at } = instances(2);
    const [ada = fixedId(UserId, "a"), bob = fixedId(UserId, "b")] = people(2);
    await at(0).sync(BOOK, ada, undefined);
    const asked = await at(0).requestAccess(BOOK, bob, "Bob", "owner");
    if (!asked.ok) throw new Error(asked.reason);
    await at(0).approve(BOOK, ada, asked.value.id, undefined);

    const demote = (i: number, by: UserId, who: UserId) => at(i).setRole(BOOK, by, who, "viewer");
    const results = await Promise.all([demote(0, ada, bob), demote(1, bob, ada)]);
    expect(results.filter((r) => r.ok).length).toBeGreaterThanOrEqual(1);
    const roles = Object.values((await at(0).accessOf(BOOK))?.members ?? {}).map(
      (m): BookRole => m.role,
    );
    expect(roles.filter((role) => role === "owner")).toHaveLength(1);
  });

  it("does not run a change twice in effect when it loses a race and starts again", async () => {
    const { at } = instances(2);
    const [owner = fixedId(UserId, "owner"), asker = fixedId(UserId, "asker")] = people(2);
    await at(0).sync(BOOK, owner, undefined);
    // The same user asking from two instances at once still has one request: the latest
    await Promise.all([
      at(0).requestAccess(BOOK, asker, "Asker", "viewer"),
      at(1).requestAccess(BOOK, asker, "Asker", "editor"),
    ]);
    const access = await at(0).accessOf(BOOK);
    expect(Object.values(access?.requests ?? {}).filter((r) => r.user_id === asker)).toHaveLength(
      1,
    );
  });

  it("deletes a book the removed user alone owned, and takes them off the others", async () => {
    const { at } = instances(2);
    const [ada = fixedId(UserId, "ada"), bob = fixedId(UserId, "bob")] = people(2);
    await at(0).sync("solo", ada, undefined);
    await at(0).sync("shared", bob, undefined);
    const asked = await at(0).requestAccess("shared", ada, "Ada", "viewer");
    if (!asked.ok) throw new Error(asked.reason);
    await at(1).approve("shared", bob, asked.value.id, undefined);

    expect(await at(1).removeUser(ada)).toEqual(["solo"]);
    expect(await at(0).accessOf("solo")).toBeUndefined();
    expect(Object.keys((await at(0).accessOf("shared"))?.members ?? {})).toEqual([bob]);
    expect(await at(0).booksOf(ada)).toEqual([]);
  });
});

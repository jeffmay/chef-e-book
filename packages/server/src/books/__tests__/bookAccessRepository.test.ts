import { AccessRequestId, fixedId, UserId, type BookAccess } from "@recipe-book/shared";
import { describe, expect, it } from "vitest";
import { LocalMemoryStore } from "../../storage/localMemory.ts";
import { NetlifyBlobStore } from "../../storage/netlifyBlobs.ts";
import type { DocumentStore } from "../../storage/types.ts";
import { FakeBlobs } from "../../testing/fakeBlobs.ts";
import { BookAccessRepository } from "../bookAccessRepository.ts";

const ada = fixedId(UserId, "ada");
const bob = fixedId(UserId, "bob");

function ownedBy(userId: UserId): BookAccess {
  return { members: { [userId]: { role: "owner", added_at: 1 } }, requests: {}, updated_at: 1 };
}

/** The stores the lists can live in: one process's memory, or Blobs that writers race over. */
const STORES = [
  ["memory", (): DocumentStore => new LocalMemoryStore()],
  [
    "netlify-blobs",
    (): DocumentStore =>
      new NetlifyBlobStore("site", "chefe-test", "", new FakeBlobs({ yields: 3 })),
  ],
] as const;

describe.each(STORES)("BookAccessRepository on %s", (_name, openStore) => {
  it("indexes a user's books even when several books add them at once", async () => {
    const repo = new BookAccessRepository(openStore());
    const ids = Array.from({ length: 10 }, (_, i) => `book-${i}`);
    await Promise.all(ids.map((id) => repo.create(id, ownedBy(ada))));
    expect((await repo.booksOf(ada)).map((b) => b.book_id).sort()).toEqual([...ids].sort());
  });

  it("indexes a book a user only has a request on, without giving them a role on it", async () => {
    const repo = new BookAccessRepository(openStore());
    const request = fixedId(AccessRequestId, "r1");
    await repo.create("notes", ownedBy(bob));
    await repo.modify("notes", (access) => ({
      save: {
        ...access,
        requests: {
          [request]: {
            id: request,
            user_id: ada,
            user_name: "Ada",
            role: "viewer",
            requested_at: 2,
          },
        },
      },
      result: null,
    }));
    expect(await repo.booksNaming(ada)).toEqual(["notes"]);
    expect(await repo.booksOf(ada)).toEqual([]);

    await repo.modify("notes", (access) => ({ save: { ...access, requests: {} }, result: null }));
    expect(await repo.booksNaming(ada)).toEqual([]);
  });

  it("creates a list once: of several creators, one wins and the rest see its list", async () => {
    const repo = new BookAccessRepository(openStore());
    const people = [ada, bob, fixedId(UserId, "cy")];
    const created = await Promise.all(people.map((who) => repo.create("notes", ownedBy(who))));
    expect(created.filter((won) => won)).toHaveLength(1);
    const owner = people[created.indexOf(true)] ?? ada;
    expect(Object.keys((await repo.get("notes"))?.members ?? {})).toEqual([owner]);
    // Only the winner's index names the book
    for (const who of people) {
      expect(await repo.booksNaming(who)).toEqual(who === owner ? ["notes"] : []);
    }
  });

  it("loses no change when several are made at once, each starting again after a lost race", async () => {
    const repo = new BookAccessRepository(openStore());
    await repo.create("notes", ownedBy(ada));
    const people = Array.from({ length: 8 }, (_, i) => fixedId(UserId, `member-${i}`));
    await Promise.all(
      people.map((who) =>
        repo.modify("notes", (access) => ({
          save: {
            ...access,
            members: { ...access.members, [who]: { role: "viewer", added_at: 2 } },
          },
          result: null,
        })),
      ),
    );
    expect(Object.keys((await repo.get("notes"))?.members ?? {}).sort()).toEqual(
      [ada, ...people].sort(),
    );
    for (const who of people) expect(await repo.booksNaming(who)).toEqual(["notes"]);
  });

  it("saves nothing, and answers, when a change decides to leave the list alone", async () => {
    const repo = new BookAccessRepository(openStore());
    await repo.create("notes", ownedBy(ada));
    expect(await repo.modify("notes", () => ({ result: "refused" }))).toEqual({
      result: "refused",
    });
    expect(await repo.get("notes")).toEqual(ownedBy(ada));
  });

  it("answers `undefined` for a book with no list", async () => {
    const repo = new BookAccessRepository(openStore());
    expect(await repo.modify("nothing", () => ({ result: 1 }))).toBeUndefined();
  });

  it("forgets a list and takes the book out of everyone's index", async () => {
    const repo = new BookAccessRepository(openStore());
    await repo.create("notes", ownedBy(ada));
    await repo.remove("notes", ownedBy(ada));
    expect(await repo.get("notes")).toBeUndefined();
    expect(await repo.booksNaming(ada)).toEqual([]);
  });
});

describe("BookAccessRepository", () => {
  it("refuses to read a list it cannot validate", async () => {
    const store = new LocalMemoryStore();
    await store.save("book-x", new TextEncoder().encode('{"members":1}'));
    await expect(new BookAccessRepository(store).get("x")).rejects.toThrow(
      "access list of book x is invalid",
    );
  });
});

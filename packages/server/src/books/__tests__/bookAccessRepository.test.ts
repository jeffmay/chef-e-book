import { AccessRequestId, fixedId, UserId, type BookAccess } from "@recipe-book/shared";
import { describe, expect, it } from "vitest";
import { LocalMemoryStore } from "../../storage/localMemory.ts";
import { BookAccessRepository } from "../bookAccessRepository.ts";

const ada = fixedId(UserId, "ada");

function ownedBy(userId: UserId): BookAccess {
  return { members: { [userId]: { role: "owner", added_at: 1 } }, requests: {}, updated_at: 1 };
}

describe("BookAccessRepository", () => {
  it("indexes a user's books even when several books add them at once", async () => {
    const repo = new BookAccessRepository(new LocalMemoryStore());
    const ids = Array.from({ length: 10 }, (_, i) => `book-${i}`);
    await Promise.all(ids.map((id) => repo.save(id, ownedBy(ada), undefined)));
    expect((await repo.booksOf(ada)).map((b) => b.book_id).sort()).toEqual([...ids].sort());
  });

  it("indexes a book a user only has a request on, without giving them a role on it", async () => {
    const repo = new BookAccessRepository(new LocalMemoryStore());
    const bob = fixedId(UserId, "bob");
    const request = fixedId(AccessRequestId, "r1");
    const asked = {
      ...ownedBy(bob),
      requests: {
        [request]: { id: request, user_id: ada, user_name: "Ada", role: "viewer", requested_at: 2 },
      },
    } as const satisfies BookAccess;

    await repo.save("notes", asked, ownedBy(bob));
    expect(await repo.booksNaming(ada)).toEqual(["notes"]);
    expect(await repo.booksOf(ada)).toEqual([]);

    await repo.save("notes", ownedBy(bob), asked);
    expect(await repo.booksNaming(ada)).toEqual([]);
  });

  it("refuses to read a list it cannot validate", async () => {
    const store = new LocalMemoryStore();
    await store.save("book-x", new TextEncoder().encode('{"members":1}'));
    await expect(new BookAccessRepository(store).get("x")).rejects.toThrow(
      "access list of book x is invalid",
    );
  });
});

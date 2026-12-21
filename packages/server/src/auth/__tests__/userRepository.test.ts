import { appendAccountEntries, testUser, Username, type TestUser } from "@recipe-book/shared";
import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { createMemoryCoordination } from "../../coordination/coordination.ts";
import { LocalMemoryStore } from "../../storage/localMemory.ts";
import { NetlifyBlobStore } from "../../storage/netlifyBlobs.ts";
import type { DocumentStore } from "../../storage/types.ts";
import { FakeBlobs } from "../../testing/fakeBlobs.ts";
import { ISSUER } from "../../testing/testServer.ts";
import { UserRepository } from "../userRepository.ts";

/** A user document that names `username`, as the user's device would send it. */
function claiming(user: TestUser, username: string): Uint8Array {
  const doc = new Y.Doc();
  appendAccountEntries(doc, [
    user.genesis,
    user.sign({ change_type: "set_username", username: Username.type.assert(username) }),
  ]);
  return Y.encodeStateAsUpdate(doc);
}

const STORES = [
  [
    "memory",
    () => ({
      users: new LocalMemoryStore() as DocumentStore,
      auth_state: new LocalMemoryStore() as DocumentStore,
    }),
  ],
  [
    "netlify-blobs",
    () => {
      const blobs = new FakeBlobs({ yields: 3 });
      return {
        users: new NetlifyBlobStore("site", "chefe-users", "", blobs) as DocumentStore,
        auth_state: new NetlifyBlobStore("site", "chefe-auth", "", blobs) as DocumentStore,
      };
    },
  ],
] as const;

describe.each(STORES)("UserRepository usernames on %s", (_name, openStores) => {
  /** Instances that share the stores but each have their own locks, as separate functions do. */
  function instances(count: number) {
    const stores = openStores();
    return Array.from(
      { length: count },
      () =>
        new UserRepository(
          stores.users,
          stores.auth_state,
          ISSUER,
          Date.now,
          createMemoryCoordination().locks("users"),
        ),
    );
  }

  it("gives a name to exactly one of several users who claim it at once", async () => {
    const repos = instances(5);
    const people = ["ada", "bob", "cy", "di", "ed"].map((id) => testUser(id, id));
    const results = await Promise.all(
      people.map((user, i) =>
        repos[i]?.applyUpdate(user.user_id, claiming(user, "chef"), { allowCreate: true }),
      ),
    );
    const holders = results.flatMap((result, i) =>
      result?.ok === true && result.username === "chef" ? [people[i]?.user_id] : [],
    );
    expect(holders).toHaveLength(1);
    expect(await repos[0]?.usernameOwner("chef")).toBe(holders[0]);
    // The others kept their documents, with a sync failure saying the name is taken
    expect(results.every((result) => result?.ok === true)).toBe(true);
  });

  it("lets a user keep their own name when they sync again, from any instance", async () => {
    const [one, other] = instances(2);
    const ada = testUser("ada", "Ada");
    const first = await one?.applyUpdate(ada.user_id, claiming(ada, "ada"), { allowCreate: true });
    expect(first?.ok === true && first.username).toBe("ada");
    const again = await other?.applyUpdate(ada.user_id, claiming(ada, "ada"), {
      allowCreate: false,
    });
    expect(again?.ok === true && again.username).toBe("ada");
    expect(await other?.reservedUsername(ada.user_id)).toBe("ada");
  });

  it("frees a name for others once its owner is removed, on any instance", async () => {
    const [one, other] = instances(2);
    const ada = testUser("ada", "Ada");
    const bob = testUser("bob", "Bob");
    await one?.applyUpdate(ada.user_id, claiming(ada, "chef"), { allowCreate: true });
    await other?.remove(ada.user_id);
    expect(await one?.usernameOwner("chef")).toBeUndefined();
    const taken = await one?.applyUpdate(bob.user_id, claiming(bob, "chef"), { allowCreate: true });
    expect(taken?.ok === true && taken.username).toBe("chef");
  });
});

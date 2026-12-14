import { DeviceId, fixedId, UserId } from "@recipe-book/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  activateUserEntry,
  addUserEntry,
  deactivateUser,
  emptyUserRegistry,
  findActiveUser,
  readUserRegistry,
  sortUsersByRecent,
  updateUserEntryCache,
  USER_REGISTRY_KEY,
  type UserRegistryEntry,
} from "../userRegistry.ts";

function entry(id: string, name: string, lastUsed = 1): UserRegistryEntry {
  return {
    id: fixedId(UserId, id),
    name,
    device_id: fixedId(DeviceId, `dev-${id}`),
    has_short_password: false,
    created_at: 1,
    last_used_at: lastUsed,
  };
}

const ada = entry("ada", "Ada");
const bob = entry("bob", "Bob");

beforeEach(() => localStorage.clear());
afterEach(() => vi.restoreAllMocks());

describe("user registry", () => {
  it("adds users once and activates only a listed one", () => {
    let registry = addUserEntry(addUserEntry(emptyUserRegistry(), ada), ada);
    expect(registry.users).toHaveLength(1);
    registry = activateUserEntry(registry, bob.id, 5);
    expect(registry.active_user_id).toBeUndefined();
    registry = activateUserEntry(registry, ada.id, 5);
    expect(findActiveUser(registry)).toMatchObject({ id: ada.id, last_used_at: 5 });
    expect(findActiveUser(deactivateUser(registry))).toBeUndefined();
  });

  it("sorts by most recent use, then name", () => {
    expect(
      sortUsersByRecent([entry("b", "B", 1), entry("a", "A", 1), entry("c", "C", 9)]).map(
        (u) => u.name,
      ),
    ).toEqual(["C", "A", "B"]);
  });

  it("updates the cached name and password flag, ignoring a blank name", () => {
    const registry = addUserEntry(emptyUserRegistry(), ada);
    const updated = updateUserEntryCache(registry, ada.id, {
      name: "  ",
      has_short_password: true,
    });
    expect(updated.users[0]).toMatchObject({ name: "Ada", has_short_password: true });
    expect(updateUserEntryCache(updated, ada.id, { name: "Ada L." }).users[0]?.name).toBe("Ada L.");
    const licensed = updateUserEntryCache(updated, ada.id, { licensed: true });
    expect(licensed.users[0]?.licensed).toBe(true);
    expect(updateUserEntryCache(licensed, ada.id, { name: "Ada" }).users[0]?.licensed).toBe(true);
    expect(updateUserEntryCache(licensed, ada.id, { licensed: false }).users[0]?.licensed).toBe(
      false,
    );
  });

  it("reads what is stored, dropping only malformed entries and a dangling active id", () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    localStorage.setItem(
      USER_REGISTRY_KEY,
      JSON.stringify({ users: [ada, { id: "x" }, bob], active_user_id: "nobody" }),
    );
    const registry = readUserRegistry();
    expect(registry.users.map((u) => u.name)).toEqual(["Ada", "Bob"]);
    expect(registry.active_user_id).toBeUndefined();
  });

  it("reads an empty registry from nothing, bad JSON or the wrong shape", () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    expect(readUserRegistry()).toEqual(emptyUserRegistry());
    localStorage.setItem(USER_REGISTRY_KEY, "{");
    expect(readUserRegistry()).toEqual(emptyUserRegistry());
    localStorage.setItem(USER_REGISTRY_KEY, JSON.stringify({ users: 3 }));
    expect(readUserRegistry()).toEqual(emptyUserRegistry());
  });
});

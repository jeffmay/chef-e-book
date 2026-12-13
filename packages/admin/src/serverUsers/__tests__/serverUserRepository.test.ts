import { fixedId } from "@recipe-book/shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { parseGrant } from "../../permissions/grant.ts";
import { migratedTestDb, type TestDb } from "../../testing/testDb.ts";
import { GroupId } from "../../types/ids.ts";
import {
  addGrant,
  findServerUserByUsername,
  getBootstrapAdmin,
  getServerUser,
  groupIdsOf,
  insertServerUser,
  listGrants,
  removeGrant,
  useTotpStep,
} from "../serverUserRepository.ts";

const NOW = 1_765_000_000_000;

function grant(text: string) {
  const parsed = parseGrant(text);
  if (parsed === undefined) throw new Error(`${text} is not a grant`);
  return parsed;
}

describe("server users", () => {
  let test: TestDb;

  beforeEach(async () => {
    test = await migratedTestDb();
  });

  afterEach(() => test.dispose());

  it("stores a server user and finds it by id and by username", async () => {
    const user = await insertServerUser(test.db, { username: "alice" }, NOW);

    expect(user).toMatchObject({
      username: "alice",
      password_hash: null,
      is_bootstrap: false,
      created_at: NOW,
    });
    expect(await getServerUser(test.db, user.id)).toEqual(user);
    expect(await findServerUserByUsername(test.db, "alice")).toEqual(user);
    expect(await findServerUserByUsername(test.db, "bob")).toBeUndefined();
  });

  it("refuses a username that is taken", async () => {
    await insertServerUser(test.db, { username: "alice" }, NOW);

    await expect(insertServerUser(test.db, { username: "alice" }, NOW)).rejects.toThrow();
  });

  it("finds the bootstrap admin", async () => {
    await insertServerUser(test.db, { username: "alice" }, NOW);
    expect(await getBootstrapAdmin(test.db)).toBeUndefined();

    const root = await insertServerUser(test.db, { username: "root", is_bootstrap: true }, NOW);

    expect(await getBootstrapAdmin(test.db)).toEqual(root);
  });

  it("gives, lists and takes away grants", async () => {
    const user = await insertServerUser(test.db, { username: "alice" }, NOW);

    await addGrant(test.db, user.id, grant("owner/*"), undefined, NOW);
    await addGrant(test.db, user.id, grant("monitor/group:------family"), undefined, NOW + 1);
    // giving one it holds changes nothing
    await addGrant(test.db, user.id, grant("owner/*"), undefined, NOW + 2);
    const held = await listGrants(test.db, user.id);

    expect(held).toMatchObject([
      { role: "owner", scope: { kind: "global" }, granted_by: null, created_at: NOW },
      { role: "monitor", scope: { kind: "group", id: "------family" }, created_at: NOW + 1 },
    ]);

    expect(await removeGrant(test.db, held[0]!.id)).toBe(true);
    expect(await listGrants(test.db, user.id)).toHaveLength(1);
  });

  it("lists the groups a server user is in", async () => {
    const user = await insertServerUser(test.db, { username: "alice" }, NOW);
    const family = fixedId(GroupId, "family");
    await test.db.query("INSERT INTO groups (id, name, created_at) VALUES ($1, 'Family', $2)", [
      family,
      NOW,
    ]);
    await test.db.query(
      "INSERT INTO group_members (group_id, server_user_id, added_at) VALUES ($1, $2, $3)",
      [family, user.id, NOW],
    );

    expect(await groupIdsOf(test.db, user.id)).toEqual([family]);
  });

  it("accepts each TOTP step once, and never an older one", async () => {
    const user = await insertServerUser(test.db, { username: "alice" }, NOW);

    expect(await useTotpStep(test.db, user.id, 100)).toBe(true);
    expect(await useTotpStep(test.db, user.id, 100)).toBe(false);
    expect(await useTotpStep(test.db, user.id, 99)).toBe(false);
    expect(await useTotpStep(test.db, user.id, 101)).toBe(true);
  });
});

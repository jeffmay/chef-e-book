import { BookUserId, Companion, fixedId } from "@recipe-book/shared";
import { type } from "arktype";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { readRows } from "../../db/rows.ts";
import {
  findServerUserByUsername,
  insertServerUser,
} from "../../serverUsers/serverUserRepository.ts";
import { staleView } from "../../testing/staleView.ts";
import { MIGRATED_ADAPTERS, type TestDb } from "../../testing/testDb.ts";
import { getBookUser, linkBookUser, recordBookUserSeen } from "../bookUserRepository.ts";
import { ensureServerUser } from "../ensureServerUser.ts";

const ADA = fixedId(BookUserId, "ada");
const NOW = 1_765_000_000_000;

const Name = Companion("Name", type({ username: "string" }));
const Action = Companion("Action", type({ action: "string" }));

describe.each(MIGRATED_ADAPTERS)("ensureServerUser ($adapter)", ({ open }) => {
  let test: TestDb;

  beforeEach(async () => {
    test = await open();
  });

  afterEach(() => test.dispose());

  async function serverUsernames(): Promise<string[]> {
    const result = await test.db.query("SELECT username FROM server_users ORDER BY username");
    return readRows(Name, result.rows).map((row) => row.username);
  }

  async function actions(): Promise<string[]> {
    const result = await test.db.query("SELECT action FROM audit_log ORDER BY id");
    return readRows(Action, result.rows).map((row) => row.action);
  }

  it("makes a server user named after the book user, links it once, and audits it", async () => {
    const made = await test.db.transaction((tx) => ensureServerUser(tx, ADA, "ada", NOW));
    const again = await test.db.transaction((tx) => ensureServerUser(tx, ADA, "ada", NOW));

    expect(again).toBe(made);
    expect((await getBookUser(test.db, ADA))?.server_user_id).toBe(made);
    expect(await serverUsernames()).toEqual(["ada"]);
    expect(await actions()).toEqual(["server_user_created"]);
  });

  it("takes the next free name, even when someone took the name after a look", async () => {
    await insertServerUser(test.db, { username: "ada" }, NOW);
    await insertServerUser(test.db, { username: "ada-2" }, NOW);
    // As if both were made just after a lookup of the names
    const stale = staleView(test.db, /FROM server_users WHERE username/);

    const made = await stale.transaction((tx) => ensureServerUser(tx, ADA, "ada", NOW));

    expect((await findServerUserByUsername(test.db, "ada-3"))?.id).toBe(made);
  });

  it("makes one server user when two first contacts arrive at once", async () => {
    const watched = staleView(test.db, /^$/);
    const ids = await Promise.all(
      [0, 1, 2].map(() => watched.transaction((tx) => ensureServerUser(tx, ADA, "ada", NOW))),
    );

    // Each holds the book user's lock before it looks, so the later ones see the first's link
    expect(watched.sql[0]).toMatch(/pg_advisory_xact_lock/);
    expect(new Set(ids).size).toBe(1);
    expect(await serverUsernames()).toEqual(["ada"]);
    expect(await actions()).toEqual(["server_user_created"]);
  });

  it("keeps the link an admin made after its check, and takes back its own server user", async () => {
    await recordBookUserSeen(test.db, { id: ADA, username: "ada" }, NOW);
    const family = await insertServerUser(test.db, { username: "family" }, NOW);
    await linkBookUser(test.db, ADA, family.id, "admin", NOW);
    const stale = staleView(test.db, /WHERE b\.id = \$1/, 1);

    const linked = await stale.transaction((tx) => ensureServerUser(tx, ADA, "ada", NOW));

    expect(linked).toBe(family.id);
    expect(await serverUsernames()).toEqual(["family"]);
    expect(await actions()).toEqual([]);
  });
});

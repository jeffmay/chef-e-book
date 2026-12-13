import { BookUserId, fixedId } from "@recipe-book/shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  addGroupMember,
  createGroup,
  findGroupByName,
  groupMembers,
  listGroups,
  removeGroupMember,
} from "../../serverUsers/groups.ts";
import {
  deleteServerUser,
  insertServerUser,
  listServerUsers,
} from "../../serverUsers/serverUserRepository.ts";
import { MIGRATED_ADAPTERS, type TestDb } from "../../testing/testDb.ts";
import { ServerUserId } from "../../types/ids.ts";
import {
  deleteBookUser,
  getBookUser,
  linkBookUser,
  listBookUsers,
  recordBookUserSeen,
  unlinkBookUser,
} from "../bookUserRepository.ts";
import {
  createLinkCode,
  formatLinkCode,
  LINK_CODE_TTL_MS,
  normalizeLinkCode,
  redeemLinkCode,
} from "../linkCodes.ts";

const ADA = fixedId(BookUserId, "ada");
const BOB = fixedId(BookUserId, "bob");
const PERCENT = fixedId(BookUserId, "100pct");

describe.each(MIGRATED_ADAPTERS)("book users, links, codes and groups ($adapter)", ({ open }) => {
  let test: TestDb;

  beforeEach(async () => {
    test = await open();
  });

  afterEach(() => test.dispose());

  describe("book users", () => {
    it("records a book user, then updates their username and last seen time", async () => {
      await recordBookUserSeen(test.db, { id: ADA }, 1_000);
      await recordBookUserSeen(test.db, { id: ADA, username: "ada" }, 2_000);

      expect(await getBookUser(test.db, ADA)).toEqual({
        id: ADA,
        username: "ada",
        created_at: 1_000,
        last_seen_at: 2_000,
        server_user_id: null,
        server_username: null,
        linked_via: null,
      });
    });

    it("filters by text (taking % and _ literally), server user and group", async () => {
      const family = await insertServerUser(test.db, { username: "family" }, 1);
      const group = await createGroup(test.db, "Family", undefined, 1);
      if (group === undefined) throw new Error("No group");
      await addGroupMember(test.db, group.id, family.id, undefined, 1);
      await recordBookUserSeen(test.db, { id: ADA, username: "ada" }, 1);
      await recordBookUserSeen(test.db, { id: BOB, username: "bob" }, 1);
      await recordBookUserSeen(test.db, { id: PERCENT, username: "a_b%" }, 1);
      await linkBookUser(test.db, ADA, family.id, "admin", 1);

      const usernames = async (filter: Parameters<typeof listBookUsers>[1]) =>
        (await listBookUsers(test.db, filter)).map((row) => row.username);

      expect(await usernames({})).toEqual(["a_b%", "ada", "bob"]);
      expect(await usernames({ text: "A" })).toEqual(["a_b%", "ada"]);
      expect(await usernames({ text: "_b%" })).toEqual(["a_b%"]);
      expect(await usernames({ server_user_id: family.id })).toEqual(["ada"]);
      expect(await usernames({ group_id: group.id })).toEqual(["ada"]);
    });

    it("links a book user to one server user at a time", async () => {
      const first = await insertServerUser(test.db, { username: "first" }, 1);
      const second = await insertServerUser(test.db, { username: "second" }, 1);
      await recordBookUserSeen(test.db, { id: ADA }, 1);

      expect(await linkBookUser(test.db, ADA, first.id, "admin", 1)).toBe(true);
      expect(await linkBookUser(test.db, ADA, second.id, "code", 1)).toBe(false);
      expect((await getBookUser(test.db, ADA))?.server_username).toBe("first");

      expect(await unlinkBookUser(test.db, ADA)).toBe(true);
      expect(await unlinkBookUser(test.db, ADA)).toBe(false);
    });

    it("forgets the link with the book user, and the link with the server user", async () => {
      const family = await insertServerUser(test.db, { username: "family" }, 1);
      await recordBookUserSeen(test.db, { id: ADA }, 1);
      await recordBookUserSeen(test.db, { id: BOB }, 1);
      await linkBookUser(test.db, ADA, family.id, "admin", 1);
      await linkBookUser(test.db, BOB, family.id, "admin", 1);

      await deleteBookUser(test.db, ADA);
      expect(await getBookUser(test.db, ADA)).toBeUndefined();

      expect(await deleteServerUser(test.db, family.id)).toBe(true);
      expect((await getBookUser(test.db, BOB))?.server_user_id).toBeNull();
    });
  });

  describe("link codes", () => {
    it("reads a code typed by hand, with confusable letters as digits", () => {
      expect(normalizeLinkCode(" abcde-fghjk ")).toBe("ABCDEFGHJK");
      expect(normalizeLinkCode("O0IL1")).toBe("00111");
      expect(formatLinkCode("ABCDEFGHJK")).toBe("ABCDE-FGHJK");
    });

    it("works once, until it expires", async () => {
      const family = await insertServerUser(test.db, { username: "family" }, 1);
      const code = await createLinkCode(test.db, family.id, ADA, 1_000);
      const late = await createLinkCode(test.db, family.id, ADA, 1_000);

      expect(code).toMatch(/^[0-9A-HJKMNP-TV-Z]{10}$/);
      expect(await redeemLinkCode(test.db, formatLinkCode(code).toLowerCase(), 2_000)).toEqual({
        status: "redeemed",
        server_user_id: family.id,
        created_by: ADA,
      });
      expect(await redeemLinkCode(test.db, code, 2_000)).toEqual({ status: "unknown" });
      expect(await redeemLinkCode(test.db, late, 1_000 + LINK_CODE_TTL_MS)).toEqual({
        status: "expired",
      });
      expect(await redeemLinkCode(test.db, late, 1_000 + LINK_CODE_TTL_MS)).toEqual({
        status: "unknown",
      });
    });
  });

  describe("groups and server users", () => {
    it("makes groups with unique names, and lists their members", async () => {
      const ada = await insertServerUser(test.db, { username: "ada" }, 1);
      const bob = await insertServerUser(test.db, { username: "bob" }, 1);
      const group = await createGroup(test.db, "Family", ada.id, 5);
      if (group === undefined) throw new Error("No group");

      expect(await createGroup(test.db, "Family", ada.id, 6)).toBeUndefined();
      expect((await findGroupByName(test.db, "Family"))?.id).toBe(group.id);

      await addGroupMember(test.db, group.id, bob.id, ada.id, 7);
      await addGroupMember(test.db, group.id, ada.id, undefined, 8);
      expect(await groupMembers(test.db, group.id)).toEqual([
        { server_user_id: ada.id, username: "ada", added_at: 8, added_by_username: null },
        { server_user_id: bob.id, username: "bob", added_at: 7, added_by_username: "ada" },
      ]);
      expect(await listGroups(test.db)).toEqual([
        { id: group.id, name: "Family", created_at: 5, member_count: 2 },
      ]);

      expect(await removeGroupMember(test.db, group.id, bob.id)).toBe(true);
      expect(await removeGroupMember(test.db, group.id, bob.id)).toBe(false);
    });

    it("lists server users by text and group, and never deletes the bootstrap admin", async () => {
      // Fixed ids: the text filter matches ids too, and a random one could contain "ro"
      const root = await insertServerUser(
        test.db,
        { id: fixedId(ServerUserId, "root"), username: "root", is_bootstrap: true },
        1,
      );
      const ada = await insertServerUser(
        test.db,
        { id: fixedId(ServerUserId, "ada"), username: "ada" },
        1,
      );
      const group = await createGroup(test.db, "Family", undefined, 1);
      if (group === undefined) throw new Error("No group");
      await addGroupMember(test.db, group.id, ada.id, undefined, 1);

      expect((await listServerUsers(test.db)).map((u) => u.username)).toEqual(["ada", "root"]);
      expect((await listServerUsers(test.db, { text: "RO" })).map((u) => u.username)).toEqual([
        "root",
      ]);
      expect(
        (await listServerUsers(test.db, { group_id: group.id })).map((u) => u.username),
      ).toEqual(["ada"]);
      expect(await deleteServerUser(test.db, root.id)).toBe(false);
    });
  });
});

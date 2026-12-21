import { BookUserId, Companion, fixedId, testDevice, type UserAccount } from "@recipe-book/shared";
import { type } from "arktype";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  getBookUser,
  linkBookUser,
  recordBookUserSeen,
} from "../../bookUsers/bookUserRepository.ts";
import { addGroupMember, createGroup, groupMembers } from "../../serverUsers/groups.ts";
import {
  findServerUserByUsername,
  getServerUser,
  insertServerUser,
} from "../../serverUsers/serverUserRepository.ts";
import { consoleKit, consoleListener, type ConsoleKit } from "../../testing/consoleKit.ts";
import { FakeDirectory } from "../../testing/fakeDirectory.ts";
import { readRow } from "../../db/rows.ts";
import { staleView } from "../../testing/staleView.ts";
import { MIGRATED_ADAPTERS } from "../../testing/testDb.ts";
import { createAdminApp } from "../createAdminApp.ts";
import type { GroupId, ServerUserId } from "../../types/ids.ts";

const ADA = fixedId(BookUserId, "ada");
const BOB = fixedId(BookUserId, "bob");
const TABLET = testDevice("Tablet", 7, 5_000);

function account(id: BookUserId, name: string): UserAccount {
  const phone = testDevice(`${name}-phone`, 3);
  return {
    id,
    name,
    created_at: 1_000,
    updated_at: 1_000,
    devices: [phone.key],
    known_device_ids: [phone.key.device_id],
    servers: [],
    passkeys: [],
  };
}

describe.each(MIGRATED_ADAPTERS)("the directory pages ($adapter)", ({ open }) => {
  let kit: ConsoleKit;
  let directory: FakeDirectory;
  let family: GroupId;
  let adaServerUser: ServerUserId;

  beforeEach(async () => {
    directory = new FakeDirectory();
    kit = await consoleKit({ directory, open });
    const group = await createGroup(kit.db, "Family", undefined, 1);
    if (group === undefined) throw new Error("No group");
    family = group.id;
    await kit.makeAdmin("root", ["owner/*"], { bootstrap: true });
    await kit.makeAdmin("carol", [`owner/group:${family}`], { groups: [family] });
    await kit.makeAdmin("mo", ["monitor/*"]);
    adaServerUser = (await insertServerUser(kit.db, { username: "ada-family" }, 1)).id;
    await addGroupMember(kit.db, family, adaServerUser, undefined, 1);
    await recordBookUserSeen(kit.db, { id: ADA, username: "ada" }, 1);
    await recordBookUserSeen(kit.db, { id: BOB, username: "bob" }, 1);
    await linkBookUser(kit.db, ADA, adaServerUser, "license", 1);
    directory.accounts.set(ADA, account(ADA, "Ada"));
    directory.bookRoles.set(ADA, [{ book_id: "book-------1", role: "owner" }]);
    directory.pending.set(ADA, [{ device: TABLET.key, requested_at: 6_000 }]);
    directory.orphans.set(ADA, [{ book_id: "book-------1", other_members: 2 }]);
  });

  afterEach(() => kit.dispose());

  const RemovalDetail = Companion(
    "RemovalDetail",
    type({ detail: { username: "string", deleted_books: "string[]" } }),
  );

  async function removalAudit() {
    const result = await kit.db.query(
      "SELECT detail FROM audit_log WHERE action = 'book_user_removed'",
    );
    return readRow(RemovalDetail, result.rows)?.detail;
  }

  describe("book users", () => {
    it("lists the book users an admin's grants reach", async () => {
      const root = await kit.login("root");
      const carol = await kit.login("carol");

      const all = (await root.get("/book-users").expect(200)).text;
      expect(all).toContain("/book-users/" + ADA);
      expect(all).toContain("/book-users/" + BOB);

      const mine = (await carol.get("/book-users").expect(200)).text;
      expect(mine).toContain("/book-users/" + ADA);
      expect(mine).not.toContain("/book-users/" + BOB);
      await carol.get(`/book-users/${BOB}`).expect(404);
    });

    it("filters by text and group", async () => {
      const root = await kit.login("root");

      const byText = (await root.get("/book-users?q=BO").expect(200)).text;
      expect(byText).not.toContain("/book-users/" + ADA);
      const byGroup = (await root.get(`/book-users?group=${family}`).expect(200)).text;
      expect(byGroup).not.toContain("/book-users/" + BOB);
    });

    it("shows the account, books and waiting devices, and declines a device", async () => {
      const carol = await kit.login("carol");

      const detail = (await carol.get(`/book-users/${ADA}`).expect(200)).text;
      expect(detail).toContain("Ada-phone");
      expect(detail).toContain("book-------1");
      expect(detail).toContain("Tablet");

      await carol
        .post(`/book-users/${ADA}/decline-device`, { device_id: TABLET.key.device_id })
        .expect(303);
      expect(await directory.pendingDevices(ADA)).toEqual([]);
    });

    it("shows a monitor the details but nothing to change", async () => {
      const mo = await kit.login("mo");

      const detail = (await mo.get(`/book-users/${ADA}`).expect(200)).text;
      expect(detail).toContain("Ada-phone");
      expect(detail).not.toContain("Decline");
      expect(detail).not.toContain("Unlink");
      expect(detail).not.toContain("Remove from this server");
      await mo.post(`/book-users/${ADA}/remove`, { confirm: "yes" }).expect(403);
      expect(directory.removed).toEqual([]);
    });

    it("links a book user to a new server user, and unlinks", async () => {
      const root = await kit.login("root");

      await root.post(`/book-users/${BOB}/link`, { username: "bob", create: "yes" }).expect(303);
      const bob = await findServerUserByUsername(kit.db, "bob");
      expect((await getBookUser(kit.db, BOB))?.server_user_id).toBe(bob?.id);
      await root.post(`/book-users/${BOB}/link`, { username: "ada-family" }).expect(409);

      await root.post(`/book-users/${BOB}/unlink`).expect(303);
      expect((await getBookUser(kit.db, BOB))?.server_user_id).toBeNull();
      await root.post(`/book-users/${BOB}/link`, { username: "ada-family" }).expect(303);
      expect((await getBookUser(kit.db, BOB))?.server_user_id).toBe(adaServerUser);
    });

    it("answers that a username is taken when someone made it after the page looked", async () => {
      const root = await kit.login("root");
      await insertServerUser(kit.db, { username: "bob" }, 1);
      const stale = consoleListener(
        createAdminApp({
          ...kit.deps,
          db: staleView(kit.db, /FROM server_users WHERE username/),
        }),
      );

      const answer = await root
        .postTo(stale, `/book-users/${BOB}/link`, { username: "bob", create: "yes" })
        .expect(409);

      expect(answer.text).toContain("That username was just taken.");
      expect((await getBookUser(kit.db, BOB))?.server_user_id).toBeNull();
    });

    it("removes a book user only once it is confirmed, naming the books that go with them", async () => {
      const carol = await kit.login("carol");

      const detail = (await carol.get(`/book-users/${ADA}`).expect(200)).text;
      expect(detail).toContain("only owner of 1 book(s)");
      await carol.post(`/book-users/${ADA}/remove`).expect(400);
      expect(directory.removed).toEqual([]);

      await carol.post(`/book-users/${ADA}/remove`, { confirm: "yes" }).expect(303);
      expect(directory.removed).toEqual([ADA]);
      expect(await getBookUser(kit.db, ADA)).toBeUndefined();
      expect(await removalAudit()).toEqual({ username: "ada", deleted_books: ["book-------1"] });
    });

    it("records the books removing deleted, not the ones the page expected", async () => {
      const carol = await kit.login("carol");
      // Someone else became an owner of the book between the confirm page and the removal
      directory.deletesOnRemove.set(ADA, []);

      await carol.post(`/book-users/${ADA}/remove`, { confirm: "yes" }).expect(303);

      expect(await removalAudit()).toEqual({ username: "ada", deleted_books: [] });
    });
  });

  describe("server users and groups", () => {
    it("makes a link code for a server user", async () => {
      const carol = await kit.login("carol");

      const made = await carol.post(`/server-users/${adaServerUser}/link-code`).expect(200);

      expect(made.text).toMatch(/[0-9A-Z]{5}-[0-9A-Z]{5}/);
    });

    it("lets a group's owner add a newcomer, but not an admin they do not manage", async () => {
      const carol = await kit.login("carol");
      await insertServerUser(kit.db, { username: "newbie" }, 1);

      await carol.post(`/groups/${family}/add-member`, { username: "newbie" }).expect(303);
      await carol.post(`/groups/${family}/add-member`, { username: "mo" }).expect(403);
      await carol.post(`/groups/${family}/add-member`, { username: "nobody" }).expect(403);

      expect((await groupMembers(kit.db, family)).map((m) => m.username)).toEqual([
        "ada-family",
        "carol",
        "newbie",
      ]);
    });

    it("takes a member out of a group", async () => {
      const carol = await kit.login("carol");

      await carol
        .post(`/groups/${family}/remove-member`, { server_user_id: adaServerUser })
        .expect(303);

      expect((await groupMembers(kit.db, family)).map((m) => m.username)).toEqual(["carol"]);
      // Out of the group, Ada's server user is out of Carol's reach
      await carol.get(`/server-users/${adaServerUser}`).expect(404);
    });

    it("makes groups for those with a role over everything, refusing a taken name", async () => {
      const root = await kit.login("root");
      const carol = await kit.login("carol");

      await root.post("/groups", { name: "Friends", join: "yes" }).expect(303);
      await root.post("/groups", { name: "Friends" }).expect(409);
      await carol.post("/groups", { name: "Carol's" }).expect(403);
      expect((await root.get("/groups").expect(200)).text).toContain("Friends");
    });

    it("removes a server user once confirmed, and never the bootstrap admin", async () => {
      const root = await kit.login("root");
      await kit.makeAdmin("olivia", ["owner/*"]);
      const bootstrap = await findServerUserByUsername(kit.db, "root");
      if (bootstrap === undefined) throw new Error("No bootstrap admin");

      await root.post(`/server-users/${adaServerUser}/remove`).expect(400);
      await root.post(`/server-users/${adaServerUser}/remove`, { confirm: "yes" }).expect(303);
      expect(await getServerUser(kit.db, adaServerUser)).toBeUndefined();
      expect((await getBookUser(kit.db, ADA))?.server_user_id).toBeNull();

      const asOlivia = await kit.login("olivia");
      await asOlivia.post(`/server-users/${bootstrap.id}/remove`, { confirm: "yes" }).expect(403);
      expect(await findServerUserByUsername(kit.db, "root")).toBeDefined();
    });
  });
});

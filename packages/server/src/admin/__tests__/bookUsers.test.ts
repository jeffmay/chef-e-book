import {
  type Db,
  getBookUser,
  insertServerUser,
  linkBookUser,
  type ServerUser,
} from "@recipe-book/admin";
import {
  ensureBookMeta,
  fixedId,
  RecipeBookId,
  signDeviceRequest,
  testDevice,
  testUser,
} from "@recipe-book/shared";
import request from "supertest";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import * as Y from "yjs";
import {
  asUser,
  CLIENT_ID,
  createAdminTestServer,
  login,
  type SignedIn,
  signUp,
  syncBook,
  type TestServer,
} from "../../testing/testServer.ts";

const SHARED = fixedId(RecipeBookId, "shared");
const BOBS = fixedId(RecipeBookId, "bobs");
const BOBS_NOTES = fixedId(RecipeBookId, "bobs-notes");

describe("book users and the admin database", () => {
  let server: TestServer & { adminDb: Db };
  let ada: SignedIn;
  let bob: SignedIn;

  beforeEach(async () => {
    server = await createAdminTestServer();
    ada = await signUp(server, testUser("ada", "Ada"), "ada");
    bob = await signUp(server, testUser("bob", "Bob"), "bob");
  });

  afterEach(() => server.adminDb.close());

  async function serverUserFor(who: SignedIn, username: string): Promise<ServerUser> {
    const serverUser = await insertServerUser(server.adminDb, { username }, server.clock.now);
    await linkBookUser(server.adminDb, who.user.user_id, serverUser.id, "admin", server.clock.now);
    return serverUser;
  }

  describe("recording", () => {
    it("records a book user with their username when they join, and again when they log in", async () => {
      const joined = await getBookUser(server.adminDb, ada.user.user_id);
      expect(joined).toMatchObject({ username: "ada", server_user_id: null });

      server.clock.now += 60_000;
      await login(server, ada);

      expect((await getBookUser(server.adminDb, ada.user.user_id))?.last_seen_at).toBe(
        server.clock.now,
      );
    });
  });

  describe("/server-user", () => {
    it("says a book user is not linked until they are", async () => {
      await asUser(server, ada, "get", "/server-user").expect(200, { server_user: null });
      const family = await serverUserFor(ada, "family");

      await asUser(server, ada, "get", "/server-user").expect(200, {
        server_user: { id: family.id, username: "family", licensed: false, licenses: [] },
      });
    });

    it("lets a linked book user make a code that links another book user, once", async () => {
      const family = await serverUserFor(ada, "family");
      await asUser(server, bob, "post", "/server-user/link-codes").expect(409);

      const made = await asUser(server, ada, "post", "/server-user/link-codes").expect(200);
      expect(made.body.code).toMatch(/^[0-9A-Z]{5}-[0-9A-Z]{5}$/);

      // Typed by hand: lower case and spaces are fine
      const typed = String(made.body.code).toLowerCase().replace("-", " ");
      await asUser(server, bob, "post", "/server-user/link")
        .send({ code: typed })
        .expect(200, {
          server_user: { id: family.id, username: "family", licensed: false, licenses: [] },
        });
      expect(await getBookUser(server.adminDb, bob.user.user_id)).toMatchObject({
        server_user_id: family.id,
        linked_via: "code",
      });

      const carol = await signUp(server, testUser("carol", "Carol"), "carol");
      await asUser(server, carol, "post", "/server-user/link").send({ code: typed }).expect(400);
    });

    it("refuses an expired code, and a book user who is already linked", async () => {
      await serverUserFor(ada, "family");
      await serverUserFor(bob, "bobs-own");
      const made = await asUser(server, ada, "post", "/server-user/link-codes").expect(200);

      await asUser(server, bob, "post", "/server-user/link")
        .send({ code: made.body.code })
        .expect(409);
      const carol = await signUp(server, testUser("carol", "Carol"), "carol");
      server.clock.now += 16 * 60_000;
      const answer = await asUser(server, carol, "post", "/server-user/link")
        .send({ code: made.body.code })
        .expect(400);
      expect(answer.body).toEqual({ error: "That code no longer works. Ask for a new one." });
    });

    it("does not count an expired code towards the wait for wrong ones", async () => {
      await serverUserFor(ada, "family");
      const codes: string[] = [];
      for (let i = 0; i < 5; i++) {
        const made = await asUser(server, ada, "post", "/server-user/link-codes").expect(200);
        codes.push(made.body.code);
      }
      server.clock.now += 16 * 60_000;
      for (const code of codes) {
        await asUser(server, bob, "post", "/server-user/link").send({ code }).expect(400);
      }

      const fresh = await asUser(server, ada, "post", "/server-user/link-codes").expect(200);
      await asUser(server, bob, "post", "/server-user/link")
        .send({ code: fresh.body.code })
        .expect(200);
    });

    it("waits 15 minutes after five wrong codes", async () => {
      for (let i = 0; i < 5; i++) {
        await asUser(server, bob, "post", "/server-user/link")
          .send({ code: "AAAAA-AAAAA" })
          .expect(400);
      }
      await asUser(server, bob, "post", "/server-user/link")
        .send({ code: "AAAAA-AAAAA" })
        .expect(429);
    });

    it("unlinks", async () => {
      await serverUserFor(ada, "family");

      await asUser(server, ada, "delete", "/server-user/link").expect(200, { server_user: null });

      expect((await getBookUser(server.adminDb, ada.user.user_id))?.server_user_id).toBeNull();
    });
  });

  describe("the directory", () => {
    async function shareBooks() {
      const shared = new Y.Doc();
      ensureBookMeta(shared, { id: SHARED, name: "Shared" });
      await syncBook(server, ada, SHARED, shared).expect(200);
      const asked = await asUser(server, bob, "post", `/books/${SHARED}/requests`)
        .send({ role: "editor" })
        .expect(201);
      await asUser(server, ada, "post", `/books/${SHARED}/requests/${asked.body.id}/approve`)
        .send({})
        .expect(200);
      const bobs = new Y.Doc();
      ensureBookMeta(bobs, { id: BOBS, name: "Bob's" });
      await syncBook(server, bob, BOBS, bobs).expect(200);
      const adaAsks = await asUser(server, ada, "post", `/books/${BOBS}/requests`)
        .send({ role: "viewer" })
        .expect(201);
      await asUser(server, bob, "post", `/books/${BOBS}/requests/${adaAsks.body.id}/approve`)
        .send({})
        .expect(200);
    }

    it("reads a book user's account and books", async () => {
      await shareBooks();

      expect((await server.directory.account(ada.user.user_id))?.name).toBe("Ada");
      expect(await server.directory.books(ada.user.user_id)).toEqual([
        { book_id: BOBS, role: "viewer" },
        { book_id: SHARED, role: "owner" },
      ]);
      expect(await server.directory.orphanedBooks(ada.user.user_id)).toEqual([
        { book_id: SHARED, other_members: 1 },
      ]);
    });

    it("lists and declines a new device waiting to join", async () => {
      const tablet = testDevice("Tablet", 9);
      const signed = signDeviceRequest({
        user_id: ada.user.user_id,
        device: tablet.key,
        secret_key: tablet.secret_key,
        requested_at: server.clock.now,
      });
      await asUser(server, ada, "post", "/users/device-requests")
        .send({ request: signed })
        .expect(201);

      const pending = await server.directory.pendingDevices(ada.user.user_id);
      expect(pending.map((waiting) => waiting.device.name)).toEqual(["Tablet"]);

      expect(
        await server.directory.declinePendingDevice(ada.user.user_id, tablet.key.device_id),
      ).toBe(true);
      expect(await server.directory.pendingDevices(ada.user.user_id)).toEqual([]);
    });

    it("removes a book user: their account, username, roles and the books only they own", async () => {
      await shareBooks();

      expect(await server.directory.remove(ada.user.user_id)).toEqual([SHARED]);

      expect(await server.directory.account(ada.user.user_id)).toBeUndefined();
      expect(await server.books.accessOf(SHARED)).toBeUndefined();
      expect(await server.books.loadState(SHARED)).toBeNull();
      expect(Object.keys((await server.books.accessOf(BOBS))?.members ?? {})).toEqual([
        bob.user.user_id,
      ]);
      expect(await server.directory.books(bob.user.user_id)).toEqual([
        { book_id: BOBS, role: "owner" },
      ]);
      expect(await server.auth.users.usernameOwner("ada")).toBeUndefined();
      await syncBook(server, ada, fixedId(RecipeBookId, "comeback")).expect(403);
      await request(server.app)
        .post("/oauth/token")
        .set("Cookie", ada.cookie)
        .send({ grant_type: "refresh_token", client_id: CLIENT_ID, delivery: "cookie" })
        .expect(400);
    });

    it("takes back the requests a removed book user left waiting", async () => {
      await shareBooks();
      const notes = new Y.Doc();
      ensureBookMeta(notes, { id: BOBS_NOTES, name: "Bob's notes" });
      await syncBook(server, bob, BOBS_NOTES, notes).expect(200);
      await asUser(server, ada, "post", `/books/${BOBS_NOTES}/requests`)
        .send({ role: "editor" })
        .expect(201);

      await server.directory.remove(ada.user.user_id);

      expect((await server.books.accessOf(BOBS_NOTES))?.requests).toEqual({});
      expect(Object.keys((await server.books.accessOf(BOBS_NOTES))?.members ?? {})).toEqual([
        bob.user.user_id,
      ]);
    });

    it("keeps a book that gained another owner after the console listed it", async () => {
      await shareBooks();
      expect(await server.directory.orphanedBooks(ada.user.user_id)).toEqual([
        { book_id: SHARED, other_members: 1 },
      ]);
      await asUser(server, ada, "put", `/books/${SHARED}/members/${bob.user.user_id}`)
        .send({ role: "owner" })
        .expect(200);

      expect(await server.directory.remove(ada.user.user_id)).toEqual([]);

      expect(Object.keys((await server.books.accessOf(SHARED))?.members ?? {})).toEqual([
        bob.user.user_id,
      ]);
    });
  });
});

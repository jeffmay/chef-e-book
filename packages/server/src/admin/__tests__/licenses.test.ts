import {
  approveLicenseRequest,
  type Db,
  getBookUser,
  getLicenseRequest,
  insertServerUser,
  LicenseRequestId,
  type ContactMessage,
  UNLIMITED_LICENSE_KIND,
} from "@recipe-book/admin";
import {
  ContactResponse,
  ensureBookMeta,
  fixedId,
  LicenseRequestResponse,
  RecipeBookId,
  testUser,
} from "@recipe-book/shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import * as Y from "yjs";
import {
  asUser,
  createAdminTestServer,
  type SignedIn,
  signUp,
  syncBook,
  type TestServer,
} from "../../testing/testServer.ts";

const SHARED = fixedId(RecipeBookId, "shared");

describe("asking for a license", () => {
  let server: TestServer & { adminDb: Db; outbox: ContactMessage[] };
  let ada: SignedIn;
  let bob: SignedIn;

  beforeEach(async () => {
    server = await createAdminTestServer();
    ada = await signUp(server, testUser("ada", "Ada"), "ada");
    bob = await signUp(server, testUser("bob", "Bob"), "bob");
  });

  afterEach(() => server.adminDb.close());

  /** Adds and verifies an email address for `who`, with the code from the outbox. */
  async function verifiedEmail(who: SignedIn, email: string): Promise<string> {
    const added = await asUser(server, who, "post", "/server-user/contacts")
      .send({ kind: "email", value: email })
      .expect(201);
    const contact = ContactResponse.type.assert(added.body).contact;
    const code = server.outbox.at(-1)?.code ?? "";
    await asUser(server, who, "post", `/server-user/contacts/${contact.id}/verify`)
      .send({ code })
      .expect(200);
    return contact.id;
  }

  async function requestLicense(who: SignedIn, contactId: string) {
    const made = await asUser(server, who, "post", "/server-user/license-requests")
      .send({ license_kind_id: UNLIMITED_LICENSE_KIND, contact_id: contactId })
      .expect(201);
    return LicenseRequestResponse.type.assert(made.body).request;
  }

  it("lists the license kinds that may be asked for", async () => {
    const kinds = await asUser(server, ada, "get", "/server-user/license-kinds").expect(200);

    expect(kinds.body.kinds).toEqual([
      expect.objectContaining({ id: UNLIMITED_LICENSE_KIND, name: "unlimited" }),
    ]);
  });

  it("makes a server user named after the username for a book user's first contact", async () => {
    await insertServerUser(server.adminDb, { username: "ada" }, 1);

    const added = await asUser(server, ada, "post", "/server-user/contacts")
      .send({ kind: "email", value: " Ada@Example.com " })
      .expect(201);

    expect(added.body.contact).toMatchObject({ value: "ada@example.com", verified: false });
    expect(server.outbox).toEqual([
      { kind: "email", to: "ada@example.com", code: expect.stringMatching(/^\d{6}$/) },
    ]);
    expect(await getBookUser(server.adminDb, ada.user.user_id)).toMatchObject({
      server_username: "ada-2",
      linked_via: "license",
    });
  });

  it("refuses a malformed contact, a wrong code, and someone else's contact", async () => {
    await asUser(server, ada, "post", "/server-user/contacts")
      .send({ kind: "phone", value: "555 0100" })
      .expect(400);
    const added = await asUser(server, ada, "post", "/server-user/contacts")
      .send({ kind: "phone", value: "+1 555 010 0199" })
      .expect(201);
    const id = ContactResponse.type.assert(added.body).contact.id;
    const code = server.outbox.at(-1)?.code ?? "";

    await asUser(server, ada, "post", `/server-user/contacts/${id}/verify`)
      .send({ code: code === "000000" ? "111111" : "000000" })
      .expect(400, { error: "That code is not right." });
    await asUser(server, bob, "post", `/server-user/contacts/${id}/verify`)
      .send({ code })
      .expect(404);
    const verified = await asUser(server, ada, "post", `/server-user/contacts/${id}/verify`)
      .send({ code })
      .expect(200);
    expect(verified.body.contact).toMatchObject({ value: "+15550100199", verified: true });
  });

  it("sends at most five codes in 15 minutes", async () => {
    for (let i = 0; i < 5; i++) {
      await asUser(server, ada, "post", "/server-user/contacts")
        .send({ kind: "email", value: `ada${i}@example.com` })
        .expect(201);
    }
    await asUser(server, ada, "post", "/server-user/contacts")
      .send({ kind: "email", value: "ada9@example.com" })
      .expect(429);

    server.clock.now += 15 * 60 * 1000;
    await asUser(server, ada, "post", "/server-user/contacts")
      .send({ kind: "email", value: "ada9@example.com" })
      .expect(201);
  });

  it("needs a verified contact to ask for a license", async () => {
    await asUser(server, ada, "post", "/server-user/license-requests")
      .send({ license_kind_id: UNLIMITED_LICENSE_KIND, contact_id: "x" })
      .expect(409);
    const added = await asUser(server, ada, "post", "/server-user/contacts")
      .send({ kind: "email", value: "ada@example.com" })
      .expect(201);

    await asUser(server, ada, "post", "/server-user/license-requests")
      .send({ license_kind_id: UNLIMITED_LICENSE_KIND, contact_id: added.body.contact.id })
      .expect(400, { error: "Verify an email address or phone number first." });
    await asUser(server, ada, "post", "/server-user/license-requests")
      .send({ license_kind_id: "------nobody", contact_id: added.body.contact.id })
      .expect(400, { error: "There is no such license here." });
  });

  it("is licensed once an admin approves, and says so to the book's other members", async () => {
    const contactId = await verifiedEmail(ada, "ada@example.com");
    const asked = await requestLicense(ada, contactId);
    expect(asked).toMatchObject({ status: "pending", kind_name: "unlimited" });
    await asUser(server, ada, "get", "/server-user/license-requests").expect(200, {
      requests: [asked],
    });

    const doc = new Y.Doc();
    ensureBookMeta(doc, { id: SHARED, name: "Shared" }, server.clock.now);
    await syncBook(server, ada, SHARED, doc).expect(200);
    const access = await asUser(server, ada, "get", `/books/${SHARED}/access`).expect(200);
    expect(access.body.members).toEqual([expect.objectContaining({ licensed: false })]);

    const request = await getLicenseRequest(server.adminDb, LicenseRequestId.type.assert(asked.id));
    if (request === undefined) throw new Error("No request");
    const admin = await insertServerUser(server.adminDb, { username: "root" }, 1);
    await approveLicenseRequest(
      server.adminDb,
      request,
      { kind: "personal" },
      admin.id,
      server.clock.now,
    );

    const mine = await asUser(server, ada, "get", "/server-user").expect(200);
    expect(mine.body.server_user).toMatchObject({
      username: "ada",
      licensed: true,
      licenses: [expect.objectContaining({ kind_name: "unlimited", group_name: "ada" })],
    });
    const after = await asUser(server, ada, "get", `/books/${SHARED}/access`).expect(200);
    expect(after.body.members).toEqual([expect.objectContaining({ licensed: true })]);
  });

  it("withdraws only the book user's own pending request", async () => {
    const asked = await requestLicense(ada, await verifiedEmail(ada, "ada@example.com"));
    await verifiedEmail(bob, "bob@example.com");

    await asUser(server, bob, "delete", `/server-user/license-requests/${asked.id}`).expect(404);
    await asUser(server, ada, "delete", `/server-user/license-requests/${asked.id}`).expect(200);
    await asUser(server, ada, "delete", `/server-user/license-requests/${asked.id}`).expect(409);
  });
});

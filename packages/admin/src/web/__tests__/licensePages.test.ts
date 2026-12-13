import { BookUserId, fixedId } from "@recipe-book/shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { linkBookUser, recordBookUserSeen } from "../../bookUsers/bookUserRepository.ts";
import { startContactVerification, verifyContact } from "../../contacts/contacts.ts";
import { activeLicensesOf, groupLicenses } from "../../licenses/groupLicenses.ts";
import { listLicenseKinds, UNLIMITED_LICENSE_KIND } from "../../licenses/licenseKinds.ts";
import { createLicenseRequest, getLicenseRequest } from "../../licenses/licenseRequests.ts";
import {
  addGroupMember,
  createGroup,
  findGroupByName,
  groupMembers,
} from "../../serverUsers/groups.ts";
import { insertServerUser } from "../../serverUsers/serverUserRepository.ts";
import { consoleKit, type ConsoleKit } from "../../testing/consoleKit.ts";
import type { GroupId, LicenseRequestId, ServerUserId } from "../../types/ids.ts";

const ADA = fixedId(BookUserId, "ada");

describe("the license pages", () => {
  let kit: ConsoleKit;
  let family: GroupId;
  let ada: ServerUserId;
  let request: LicenseRequestId;

  beforeEach(async () => {
    kit = await consoleKit();
    const group = await createGroup(kit.db, "Family", undefined, 1);
    if (group === undefined) throw new Error("No group");
    family = group.id;
    await kit.makeAdmin("root", ["owner/*"], { bootstrap: true });
    await kit.makeAdmin("carol", [`manager/group:${family}`], { groups: [family] });
    await kit.makeAdmin("mo", ["monitor/*"]);
    ada = (await insertServerUser(kit.db, { username: "ada" }, 1)).id;
    await addGroupMember(kit.db, family, ada, undefined, 1);
    await recordBookUserSeen(kit.db, { id: ADA, username: "ada" }, 1);
    await linkBookUser(kit.db, ADA, ada, "license", 1);
    const started = await startContactVerification(
      kit.db,
      ada,
      "email",
      "ada@example.com",
      kit.now(),
    );
    await verifyContact(kit.db, ada, started.contact.id, started.code ?? "", kit.now());
    request = await createLicenseRequest(
      kit.db,
      {
        server_user_id: ada,
        book_user_id: ADA,
        license_kind_id: UNLIMITED_LICENSE_KIND,
        contact_id: started.contact.id,
      },
      kit.now(),
    );
  });

  afterEach(() => kit.dispose());

  describe("license kinds", () => {
    it("makes, edits and retires kinds, for managers over everything", async () => {
      const root = await kit.login("root");
      const carol = await kit.login("carol");

      await carol
        .post("/license-kinds", {
          name: "family",
          description: "",
          max_jobs_per_month: "",
          max_tokens_per_month: "",
          max_concurrent_jobs: "",
        })
        .expect(403);
      await root
        .post("/license-kinds", {
          name: "family",
          description: "For families",
          max_jobs_per_month: "100",
          max_tokens_per_month: "",
          max_concurrent_jobs: "2",
        })
        .expect(303);
      await root
        .post("/license-kinds", {
          name: "family",
          description: "",
          max_jobs_per_month: "",
          max_tokens_per_month: "",
          max_concurrent_jobs: "",
        })
        .expect(409);
      await root
        .post("/license-kinds", {
          name: "odd",
          description: "",
          max_jobs_per_month: "0",
          max_tokens_per_month: "",
          max_concurrent_jobs: "",
        })
        .expect(400);

      const made = (await listLicenseKinds(kit.db)).find((kind) => kind.name === "family");
      expect(made).toMatchObject({
        max_jobs_per_month: 100,
        max_tokens_per_month: null,
        max_concurrent_jobs: 2,
      });
      if (made === undefined) throw new Error("No kind");
      expect((await root.get("/license-kinds").expect(200)).text).toContain("For families");
      await carol.get(`/license-kinds/${made.id}`).expect(404);

      await root
        .post(`/license-kinds/${made.id}`, {
          name: "family",
          description: "More",
          max_jobs_per_month: "",
          max_tokens_per_month: "",
          max_concurrent_jobs: "",
        })
        .expect(303);
      await root.post(`/license-kinds/${made.id}/retire`).expect(303);
      expect((await listLicenseKinds(kit.db)).map((kind) => kind.name)).toEqual(["unlimited"]);
      await root.post(`/license-kinds/${made.id}/restore`).expect(303);
      expect((await listLicenseKinds(kit.db)).map((kind) => kind.name)).toEqual([
        "family",
        "unlimited",
      ]);
    });
  });

  describe("license requests", () => {
    it("shows pending requests to those who reach the server user, with the contact for managers", async () => {
      const carol = await kit.login("carol");
      const mo = await kit.login("mo");

      const forCarol = (await carol.get("/license-requests").expect(200)).text;
      expect(forCarol).toContain("ada@example.com");
      expect(forCarol).toContain("✔︎ Approve");
      expect(forCarol).not.toContain('value="personal"');
      const forMo = (await mo.get("/license-requests").expect(200)).text;
      expect(forMo).not.toContain("ada@example.com");
      expect(forMo).not.toContain("✔︎ Approve");
    });

    it("approves into a group the server user is in, with assign_license on it", async () => {
      const carol = await kit.login("carol");
      const mo = await kit.login("mo");
      await mo.post(`/license-requests/${request}/approve`, { destination: family }).expect(403);
      await carol
        .post(`/license-requests/${request}/approve`, { destination: "personal" })
        .expect(403);

      await carol
        .post(`/license-requests/${request}/approve`, { destination: family })
        .expect(303)
        .expect("Location", `/groups/${family}`);

      expect((await activeLicensesOf(kit.db, ada, kit.now()))[0]).toMatchObject({
        group_id: family,
        request_id: request,
      });
      await carol.post(`/license-requests/${request}/decline`).expect(409);
    });

    it("approves a personal license into a new group named after the server user", async () => {
      const root = await kit.login("root");

      await root
        .post(`/license-requests/${request}/approve`, { destination: "personal" })
        .expect(303);

      const personal = await findGroupByName(kit.db, "ada");
      if (personal === undefined) throw new Error("No personal group");
      expect((await groupMembers(kit.db, personal.id)).map((m) => m.username)).toEqual(["ada"]);
      expect((await getLicenseRequest(kit.db, request))?.decided_by_username).toBe("root");
    });

    it("declines", async () => {
      const carol = await kit.login("carol");

      await carol.post(`/license-requests/${request}/decline`).expect(303);

      expect((await getLicenseRequest(kit.db, request))?.status).toBe("declined");
      expect((await carol.get("/license-requests?status=declined").expect(200)).text).toMatch(
        /declined\s+by carol/,
      );
    });
  });

  describe("group licenses", () => {
    it("gives a group a license and ends it", async () => {
      const carol = await kit.login("carol");
      await carol
        .post(`/groups/${family}/assign-license`, {
          license_kind_id: UNLIMITED_LICENSE_KIND,
          ends_on: "1970-01-02",
        })
        .expect(400);
      await carol
        .post(`/groups/${family}/assign-license`, {
          license_kind_id: UNLIMITED_LICENSE_KIND,
          ends_on: "",
        })
        .expect(303);

      const [license] = await groupLicenses(kit.db, family);
      if (license === undefined) throw new Error("No license");
      expect((await carol.get(`/groups/${family}`).expect(200)).text).toContain("running");
      expect((await carol.get("/book-users?licensed=yes").expect(200)).text).toContain(
        `/book-users/${ADA}`,
      );

      kit.advance(60_000);
      await carol.post(`/groups/${family}/end-license`, { license_id: license.id }).expect(303);
      expect(await activeLicensesOf(kit.db, ada, kit.now())).toEqual([]);
      expect((await carol.get("/book-users?licensed=yes").expect(200)).text).not.toContain(
        `/book-users/${ADA}`,
      );
    });

    it("adds a member by their verified email address", async () => {
      const root = await kit.login("root");
      const other = await createGroup(kit.db, "Friends", undefined, 1);
      if (other === undefined) throw new Error("No group");

      await root
        .post(`/groups/${other.id}/add-member`, { username: "nobody@example.com" })
        .expect(403);
      await root
        .post(`/groups/${other.id}/add-member`, { username: " ADA@example.com" })
        .expect(303);

      expect((await groupMembers(kit.db, other.id)).map((m) => m.username)).toEqual(["ada"]);
    });
  });

  it("shows a server user's licenses, requests and contacts", async () => {
    const root = await kit.login("root");
    const mo = await kit.login("mo");

    const forRoot = (await root.get(`/server-users/${ada}`).expect(200)).text;
    expect(forRoot).toContain("Server AI");
    expect(forRoot).toContain("unlimited, pending");
    expect(forRoot).toContain("ada@example.com");
    expect((await mo.get(`/server-users/${ada}`).expect(200)).text).not.toContain(
      "ada@example.com",
    );
  });
});

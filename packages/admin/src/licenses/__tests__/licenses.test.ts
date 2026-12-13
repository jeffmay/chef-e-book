import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BookUserId, fixedId } from "@recipe-book/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { linkBookUser, recordBookUserSeen } from "../../bookUsers/bookUserRepository.ts";
import {
  CONTACT_CODE_TTL_MS,
  listContacts,
  normalizeContact,
  serverUsersWithContact,
  startContactVerification,
  verifyContact,
} from "../../contacts/contacts.ts";
import { createConsoleDelivery } from "../../contacts/delivery.ts";
import { addGroupMember, createGroup, groupMembers } from "../../serverUsers/groups.ts";
import { insertServerUser, type ServerUser } from "../../serverUsers/serverUserRepository.ts";
import { migratedTestDb, type TestDb } from "../../testing/testDb.ts";
import {
  activeLicensesOf,
  assignLicense,
  endLicense,
  groupLicenses,
  licensedBookUsers,
} from "../groupLicenses.ts";
import {
  createLicenseKind,
  listLicenseKinds,
  setLicenseKindRetired,
  UNLIMITED_LICENSE_KIND,
  updateLicenseKind,
} from "../licenseKinds.ts";
import {
  approveLicenseRequest,
  createLicenseRequest,
  decideLicenseRequest,
  getLicenseRequest,
  listLicenseRequests,
} from "../licenseRequests.ts";

const ADA = fixedId(BookUserId, "ada");
const NO_LIMITS = {
  max_jobs_per_month: null,
  max_tokens_per_month: null,
  max_concurrent_jobs: null,
};

describe("licenses and contacts", () => {
  let test: TestDb;
  let ada: ServerUser;

  beforeEach(async () => {
    test = await migratedTestDb();
    ada = await insertServerUser(test.db, { username: "ada" }, 1);
    await recordBookUserSeen(test.db, { id: ADA, username: "ada" }, 1);
    await linkBookUser(test.db, ADA, ada.id, "license", 1);
  });

  afterEach(() => test.dispose());

  async function verifiedEmail() {
    const { contact, code } = await startContactVerification(
      test.db,
      ada.id,
      "email",
      "ada@example.com",
      1_000,
    );
    if (code === undefined) throw new Error("No code");
    expect(await verifyContact(test.db, ada.id, contact.id, code, 2_000)).toBe("verified");
    return contact;
  }

  describe("license kinds", () => {
    it("seeds unlimited, and makes, edits and retires kinds with unique names", async () => {
      expect((await listLicenseKinds(test.db)).map((kind) => kind.id)).toEqual([
        UNLIMITED_LICENSE_KIND,
      ]);

      const family = await createLicenseKind(
        test.db,
        { name: "family", description: "Up to 100 jobs", ...NO_LIMITS, max_jobs_per_month: 100 },
        5,
      );
      if (family === undefined) throw new Error("No kind");
      expect(
        await createLicenseKind(test.db, { name: "family", description: "", ...NO_LIMITS }, 6),
      ).toBeUndefined();
      expect(
        await updateLicenseKind(test.db, family.id, {
          name: "unlimited",
          description: "",
          ...NO_LIMITS,
        }),
      ).toBe(false);
      expect(
        await updateLicenseKind(test.db, family.id, {
          name: "family",
          description: "More",
          ...NO_LIMITS,
          max_concurrent_jobs: 2,
        }),
      ).toBe(true);

      await setLicenseKindRetired(test.db, family.id, 9);
      expect((await listLicenseKinds(test.db)).map((kind) => kind.name)).toEqual(["unlimited"]);
      const all = await listLicenseKinds(test.db, { withRetired: true });
      expect(all.find((kind) => kind.id === family.id)).toMatchObject({
        description: "More",
        max_jobs_per_month: null,
        max_concurrent_jobs: 2,
        retired_at: 9,
      });
    });
  });

  describe("group licenses", () => {
    it("is active from its start until it ends, and reaches every linked book user", async () => {
      const group = await createGroup(test.db, "Family", undefined, 1);
      if (group === undefined) throw new Error("No group");
      await addGroupMember(test.db, group.id, ada.id, undefined, 1);
      const id = await assignLicense(test.db, {
        group_id: group.id,
        license_kind_id: UNLIMITED_LICENSE_KIND,
        starts_at: 100,
      });

      expect(await activeLicensesOf(test.db, ada.id, 99)).toEqual([]);
      expect((await activeLicensesOf(test.db, ada.id, 100)).map((l) => l.kind_name)).toEqual([
        "unlimited",
      ]);
      expect(await licensedBookUsers(test.db, [ADA, fixedId(BookUserId, "bob")], 200)).toEqual(
        new Set([ADA]),
      );

      expect(await endLicense(test.db, id, 300)).toBe(true);
      expect(await endLicense(test.db, id, 400)).toBe(false);
      expect(await activeLicensesOf(test.db, ada.id, 300)).toEqual([]);
      expect(await licensedBookUsers(test.db, [ADA], 300)).toEqual(new Set());
      expect((await groupLicenses(test.db, group.id))[0]).toMatchObject({
        starts_at: 100,
        ends_at: 300,
      });
    });
  });

  describe("contacts", () => {
    it("checks email addresses and phone numbers", () => {
      expect(normalizeContact("email", "  Ada@Example.COM ")).toBe("ada@example.com");
      expect(normalizeContact("email", "ada")).toEqual({
        problem: "That is not an email address.",
      });
      expect(normalizeContact("phone", "+1 (555) 010-0199")).toBe("+15550100199");
      expect(normalizeContact("phone", "555 0100")).toMatchObject({ problem: expect.any(String) });
    });

    it("verifies a contact with its code, once", async () => {
      const contact = await verifiedEmail();

      const again = await startContactVerification(
        test.db,
        ada.id,
        "email",
        "ada@example.com",
        3_000,
      );
      expect(again.code).toBeUndefined();
      expect((await listContacts(test.db, ada.id))[0]?.verified_at).toBe(2_000);
      expect(await serverUsersWithContact(test.db, "email", "ada@example.com")).toEqual([ada.id]);
      expect(contact.kind).toBe("email");
    });

    it("refuses a wrong code five times, then any code, and an expired code", async () => {
      const { contact, code } = await startContactVerification(
        test.db,
        ada.id,
        "phone",
        "+15550100199",
        1_000,
      );
      if (code === undefined) throw new Error("No code");
      const wrong = code === "000000" ? "111111" : "000000";

      for (let i = 0; i < 5; i++) {
        expect(await verifyContact(test.db, ada.id, contact.id, wrong, 2_000)).toBe("wrong");
      }
      expect(await verifyContact(test.db, ada.id, contact.id, code, 2_000)).toBe("too_many_tries");

      // A new code starts the tries again
      const fresh = await startContactVerification(test.db, ada.id, "phone", "+15550100199", 3_000);
      expect(
        await verifyContact(
          test.db,
          ada.id,
          contact.id,
          fresh.code ?? "",
          3_000 + CONTACT_CODE_TTL_MS,
        ),
      ).toBe("expired");
      expect(await serverUsersWithContact(test.db, "phone", "+15550100199")).toEqual([]);
    });

    it("prints codes to the log, and appends them to the outbox file", async () => {
      const log = vi.fn();
      const folder = await mkdtemp(join(tmpdir(), "outbox-"));
      const outboxFile = join(folder, "outbox.jsonl");
      const delivery = createConsoleDelivery({ log, outboxFile });

      await delivery.send({ kind: "email", to: "ada@example.com", code: "123456" });
      await delivery.send({ kind: "phone", to: "+15550100199", code: "654321" });

      expect(log).toHaveBeenCalledWith("Verification code for email ada@example.com: 123456");
      expect(
        (await readFile(outboxFile, "utf8"))
          .trim()
          .split("\n")
          .map((line) => JSON.parse(line)),
      ).toEqual([
        { kind: "email", to: "ada@example.com", code: "123456" },
        { kind: "phone", to: "+15550100199", code: "654321" },
      ]);
      await rm(folder, { recursive: true });
    });
  });

  describe("license requests", () => {
    it("keeps one pending request per server user", async () => {
      const contact = await verifiedEmail();
      const request = {
        server_user_id: ada.id,
        book_user_id: ADA,
        license_kind_id: UNLIMITED_LICENSE_KIND,
        contact_id: contact.id,
      };

      const first = await createLicenseRequest(test.db, request, 10);
      const second = await createLicenseRequest(test.db, request, 20);

      expect((await getLicenseRequest(test.db, first))?.status).toBe("withdrawn");
      expect(await listLicenseRequests(test.db, { status: "pending" })).toEqual([
        expect.objectContaining({
          id: second,
          server_username: "ada",
          book_username: "ada",
          kind_name: "unlimited",
          contact_value: "ada@example.com",
          contact_verified: true,
        }),
      ]);
    });

    it("approves into a new personal group named after the username, once", async () => {
      const contact = await verifiedEmail();
      const id = await createLicenseRequest(
        test.db,
        {
          server_user_id: ada.id,
          book_user_id: ADA,
          license_kind_id: UNLIMITED_LICENSE_KIND,
          contact_id: contact.id,
        },
        10,
      );
      // Someone else's group already holds the name
      await createGroup(test.db, "ada", undefined, 1);
      const request = await getLicenseRequest(test.db, id);
      if (request === undefined) throw new Error("No request");

      const groupId = await approveLicenseRequest(
        test.db,
        request,
        { kind: "personal" },
        ada.id,
        30,
      );
      if (groupId === undefined) throw new Error("Not approved");

      expect((await groupMembers(test.db, groupId)).map((m) => m.username)).toEqual(["ada"]);
      expect((await activeLicensesOf(test.db, ada.id, 30))[0]).toMatchObject({
        group_name: "ada (2)",
        request_id: id,
      });
      expect(
        await approveLicenseRequest(test.db, request, { kind: "personal" }, ada.id, 40),
      ).toBeUndefined();
      expect(await decideLicenseRequest(test.db, id, "declined", ada.id, 50)).toBe(false);
    });
  });
});

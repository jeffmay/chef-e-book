import { Companion } from "@recipe-book/shared";
import { type } from "arktype";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { readRows } from "../rows.ts";
import { migratedTestDb, type TestDb } from "../../testing/testDb.ts";

const LicenseKindRow = Companion(
  "LicenseKindRow",
  type({
    id: "string",
    name: "string",
    max_jobs_per_month: "null",
    max_tokens_per_month: "null",
    max_concurrent_jobs: "null",
  }),
);

describe("the initial schema", () => {
  let test: TestDb;

  beforeEach(async () => {
    test = await migratedTestDb();
  });

  afterEach(() => test.dispose());

  async function addServerUser(id: string, isBootstrap = false) {
    await test.db.query(
      "INSERT INTO server_users (id, username, is_bootstrap, created_at) VALUES ($1, $2, $3, $4)",
      [id, `user-${id}`, isBootstrap, 1],
    );
  }

  it("ships an unlimited license kind with no limits", async () => {
    const result = await test.db.query(
      "SELECT id, name, max_jobs_per_month, max_tokens_per_month, max_concurrent_jobs FROM license_kinds",
    );

    expect(readRows(LicenseKindRow, result.rows)).toEqual([
      {
        id: "---unlimited",
        name: "unlimited",
        max_jobs_per_month: null,
        max_tokens_per_month: null,
        max_concurrent_jobs: null,
      },
    ]);
  });

  it("allows only one bootstrap admin", async () => {
    await addServerUser("aaaaaaaaaaaa", true);

    await expect(addServerUser("bbbbbbbbbbbb", true)).rejects.toThrow();
    await expect(addServerUser("cccccccccccc", false)).resolves.toBeUndefined();
  });

  it("refuses a global grant with an id, or a scoped grant without one", async () => {
    await addServerUser("aaaaaaaaaaaa");
    const grant = (id: string, kind: string, scopeId: string | null) =>
      test.db.query(
        "INSERT INTO grants (id, server_user_id, role, scope_kind, scope_id, created_at) VALUES ($1, 'aaaaaaaaaaaa', 'owner', $2, $3, 1)",
        [id, kind, scopeId],
      );

    await expect(grant("g1", "global", "x")).rejects.toThrow();
    await expect(grant("g2", "group", null)).rejects.toThrow();
    await expect(grant("g3", "global", null)).resolves.toBeDefined();
  });

  it("refuses the same global grant twice", async () => {
    await addServerUser("aaaaaaaaaaaa");
    const grant = (id: string) =>
      test.db.query(
        "INSERT INTO grants (id, server_user_id, role, scope_kind, created_at) VALUES ($1, 'aaaaaaaaaaaa', 'owner', 'global', 1)",
        [id],
      );

    await grant("g1");

    await expect(grant("g2")).rejects.toThrow();
  });

  it("drops a book user's link when the book user is removed", async () => {
    await addServerUser("aaaaaaaaaaaa");
    await test.db.query(
      "INSERT INTO book_users (id, created_at, last_seen_at) VALUES ('bookuser0001', 1, 1)",
    );
    await test.db.query(
      "INSERT INTO server_user_links (book_user_id, server_user_id, linked_at, linked_via) VALUES ('bookuser0001', 'aaaaaaaaaaaa', 1, 'license')",
    );

    await test.db.query("DELETE FROM book_users WHERE id = 'bookuser0001'");

    expect((await test.db.query("SELECT * FROM server_user_links")).rows).toEqual([]);
  });
});

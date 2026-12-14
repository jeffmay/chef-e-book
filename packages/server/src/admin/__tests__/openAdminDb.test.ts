import { type Db, migrate, openDb } from "@recipe-book/admin";
import { describe, expect, it, vi } from "vitest";
import { openAdminDb } from "../openAdminDb.ts";

/** A database a newer build migrated: it records a migration this build does not have. */
async function newerDatabase(): Promise<Db> {
  const db = openDb("memory://");
  await migrate(db);
  await db.query("INSERT INTO schema_migrations (version, applied_at) VALUES ($1, $2)", [
    "9999_from_the_future",
    0,
  ]);
  return db;
}

describe("openAdminDb", () => {
  it("migrates a new database and says what it ran", async () => {
    const log = vi.fn();
    const db = openDb("memory://");

    await openAdminDb("memory://", log, () => db);
    await openAdminDb("memory://", log, () => db);

    expect(log).toHaveBeenCalledTimes(1);
    expect(log).toHaveBeenCalledWith(expect.stringMatching(/^Admin database migrated: 0001_init/));
    await db.close();
  });

  it("closes the database and says why when it cannot be brought up to date", async () => {
    const db = await newerDatabase();
    const close = vi.spyOn(db, "close");

    await expect(openAdminDb("memory://", vi.fn(), () => db)).rejects.toThrow(
      /^Could not bring the admin database up to date: .*9999_from_the_future.*Run a newer build/,
    );
    expect(close).toHaveBeenCalledTimes(1);
  });
});

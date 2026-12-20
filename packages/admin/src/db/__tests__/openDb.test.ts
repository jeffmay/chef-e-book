import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Companion } from "@recipe-book/shared";
import { type } from "arktype";
import { describe, expect, it } from "vitest";
import { DatabaseUrl, openDb } from "../openDb.ts";
import { readRows } from "../rows.ts";

const Note = Companion("Note", type({ text: "string" }));

describe("DatabaseUrl", () => {
  it.each(["memory://", "pglite://./data/admin-db", "postgres://u@db/x", "postgresql://db/x"])(
    "accepts %s",
    (url) => {
      expect(DatabaseUrl.type(url)).toBe(url);
    },
  );

  it.each(["", "pglite://", "mysql://db/x", "./data/admin-db"])("refuses %j", (url) => {
    expect(DatabaseUrl.type(url)).toBeInstanceOf(type.errors);
  });
});

describe("openDb", () => {
  it("keeps a pglite database in its folder between opens", async () => {
    const folder = await mkdtemp(join(tmpdir(), "chefe-admin-db-"));
    try {
      const first = openDb(`pglite://${folder}`);
      await first.exec("CREATE TABLE notes (text text)");
      await first.query("INSERT INTO notes (text) VALUES ($1)", ["kept"]);
      await first.close();

      const second = openDb(`pglite://${folder}`);
      const rows = readRows(Note, (await second.query("SELECT text FROM notes")).rows);
      await second.close();

      expect(rows).toEqual([{ text: "kept" }]);
    } finally {
      await rm(folder, { recursive: true, force: true });
    }
  });

  it("makes the missing parent folders of a pglite folder", async () => {
    const root = await mkdtemp(join(tmpdir(), "chefe-admin-db-"));
    try {
      const db = openDb(`pglite://${join(root, "data", "admin-db")}`);
      await db.exec("CREATE TABLE notes (text text)");
      await db.close();
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("forgets a memory database when it closes", async () => {
    const first = openDb("memory://");
    await first.exec("CREATE TABLE notes (text text)");
    await first.close();

    const second = openDb("memory://");
    await expect(second.query("SELECT text FROM notes")).rejects.toThrow();
    await second.close();
  });
});

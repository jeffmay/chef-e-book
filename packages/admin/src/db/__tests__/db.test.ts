import { Companion } from "@recipe-book/shared";
import { type } from "arktype";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Db } from "../db.ts";
import { parseInt8 } from "../db.ts";
import { isUniqueViolation } from "../errors.ts";
import { readRow, readRows } from "../rows.ts";
import { pgliteTestDb, pgTestDb, type TestDb } from "../../testing/testDb.ts";

const Item = Companion("Item", type({ id: "string", at: "number.epoch" }));

describe.each([
  { adapter: "pglite", open: pgliteTestDb },
  { adapter: "pg", open: pgTestDb },
])("the $adapter adapter", ({ open }) => {
  let test: TestDb;
  let db: Db;

  beforeEach(async () => {
    test = await open();
    db = test.db;
    await db.exec("CREATE TABLE items (id text PRIMARY KEY, at bigint NOT NULL)");
  });

  afterEach(() => test.dispose());

  it("tells which unique constraint an insert broke", async () => {
    await db.exec("CREATE TABLE names (name text NOT NULL UNIQUE)");
    await db.query("INSERT INTO names (name) VALUES ($1)", ["ada"]);

    const error: unknown = await db.query("INSERT INTO names (name) VALUES ($1)", ["ada"]).then(
      () => undefined,
      (e: unknown) => e,
    );

    expect(isUniqueViolation(error, "names_name_key")).toBe(true);
    expect(isUniqueViolation(error, "another_key")).toBe(false);
    expect(isUniqueViolation(new Error("not from Postgres"), "names_name_key")).toBe(false);
  });

  it("reads bigint columns as numbers", async () => {
    await db.query("INSERT INTO items (id, at) VALUES ($1, $2)", ["a", 1_765_000_000_000]);

    const rows = readRows(Item, (await db.query("SELECT id, at FROM items")).rows);

    expect(rows).toEqual([{ id: "a", at: 1_765_000_000_000 }]);
  });

  it("binds a string array to text[]", async () => {
    await db.query("INSERT INTO items (id, at) VALUES ('a', 1), ('b', 2), ('c', 3)");

    const result = await db.query(
      "SELECT id, at FROM items WHERE id = ANY($1::text[]) ORDER BY id",
      [["a", "c", "missing"]],
    );

    expect(readRows(Item, result.rows).map((row) => row.id)).toEqual(["a", "c"]);
  });

  it("counts the rows a change touched", async () => {
    await db.query("INSERT INTO items (id, at) VALUES ('a', 1), ('b', 2)");

    expect((await db.query("UPDATE items SET at = 3")).affected).toBe(2);
  });

  it("commits a transaction that resolves", async () => {
    await db.transaction(async (tx) => {
      await tx.query("INSERT INTO items (id, at) VALUES ($1, $2)", ["a", 1]);
    });

    expect((await db.query("SELECT id FROM items")).rows).toHaveLength(1);
  });

  it("rolls back a transaction that rejects", async () => {
    await expect(
      db.transaction(async (tx) => {
        await tx.query("INSERT INTO items (id, at) VALUES ($1, $2)", ["a", 1]);
        throw new Error("changed my mind");
      }),
    ).rejects.toThrow("changed my mind");

    expect((await db.query("SELECT id FROM items")).rows).toHaveLength(0);
  });
});

describe("readRow", () => {
  it("is undefined for no rows", () => {
    expect(readRow(Item, [])).toBeUndefined();
  });

  it("refuses more than one row", () => {
    expect(() =>
      readRow(Item, [
        { id: "a", at: 1 },
        { id: "b", at: 2 },
      ]),
    ).toThrow("at most one Item");
  });

  it("refuses a row that does not match", () => {
    expect(() => readRows(Item, [{ id: "a", at: "soon" }])).toThrow("Invalid Item");
  });
});

describe("parseInt8", () => {
  it("refuses a value a number cannot hold exactly", () => {
    expect(() => parseInt8("9007199254740993")).toThrow("not a safe integer");
  });
});

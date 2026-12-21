import { migrate, openDb, type Db } from "@recipe-book/admin";
import { type } from "arktype";
import { afterEach, describe, expect, it } from "vitest";
import { parseServerConfig } from "../../config.ts";
import { LocalMemoryStore } from "../../storage/localMemory.ts";
import { runSweep } from "../runSweep.ts";

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const NOW = 1_800_000_000_000;
const open: Db[] = [];
afterEach(async () => {
  await Promise.all(open.splice(0).map((db) => db.close()));
});

async function setup() {
  const db = await openDb("memory://");
  open.push(db);
  await migrate(db);
  const stores = { server_keys: new LocalMemoryStore(), public_keys: new LocalMemoryStore() };
  const config = parseServerConfig({ STORAGE_ENGINE: "local-memory" });
  const addJob = (id: string, createdAt: number, updatedAt: number) =>
    db.query(
      `INSERT INTO ai_jobs (id, kind, book_user_id, book_id, model, state, created_at, updated_at)
       VALUES ($1, 'organize_ingredients', 'someone', 'book', 'gemma4', 'running', $2, $3)`,
      [id, createdAt, updatedAt],
    );
  const stateOf = async (id: string) =>
    type({ state: "string" })
      .array()
      .assert((await db.query("SELECT state FROM ai_jobs WHERE id = $1", [id])).rows)[0]?.state;
  return { db, stores, config, addJob, stateOf };
}

describe("runSweep", () => {
  it("finishes jobs left running past the idle time, and leaves live ones", async () => {
    const { db, stores, config, addJob, stateOf } = await setup();
    await addJob("stale", NOW - 2 * HOUR, NOW - HOUR);
    await addJob("live", NOW - 2 * HOUR, NOW - 60 * 1000);

    const result = await runSweep(config, db, stores, () => NOW);

    expect(result.finished).toBe(1);
    expect(await stateOf("stale")).toBe("done");
    expect(await stateOf("live")).toBe("running");
  });

  it("clears prompts and answers older than the retention, keeping the job", async () => {
    const { db, stores, config, addJob } = await setup();
    await addJob("old", NOW - 31 * DAY, NOW - 31 * DAY);
    await addJob("new", NOW - DAY, NOW - DAY);

    const result = await runSweep(config, db, stores, () => NOW);

    expect(result.cleared).toBe(1);
    const rows = type({ id: "string", results_deleted_at: "number | null" })
      .array()
      .assert((await db.query("SELECT id, results_deleted_at FROM ai_jobs ORDER BY id")).rows);
    expect(rows).toEqual([
      { id: "new", results_deleted_at: null },
      { id: "old", results_deleted_at: NOW },
    ]);
  });

  it("tidies the AI queue: silent workers down, requests no worker serves failed", async () => {
    const { db, stores, config, addJob } = await setup();
    await addJob("job", NOW, NOW);
    await db.query(
      `INSERT INTO ai_workers (id, name, secret_hash, models, max_concurrency, status, last_heartbeat_at, created_at, secret_rotated_at)
       VALUES ('w', 'attic', 'h', '["gemma4"]', 1, 'up', $1, $1, $1)`,
      [NOW - HOUR],
    );
    await db.query(
      `INSERT INTO ai_requests (id, job_id, kind, payload, model, created_at, updated_at)
       VALUES ('r', 'job', 'organize_ingredients', '{}', 'gemma4', $1, $1)`,
      [NOW - HOUR],
    );

    const result = await runSweep(config, db, stores, () => NOW);

    // The silent worker goes down first, so nothing that is up serves the request's model
    expect(result.queue).toEqual({ workers_down: 1, exhausted: 0, unserved: 1 });
    const rows = type({ state: "string", error_reason: "string | null" })
      .array()
      .assert((await db.query("SELECT state, error_reason FROM ai_requests")).rows);
    expect(rows).toEqual([{ state: "failed", error_reason: "unavailable" }]);
  });

  it("makes the first signing key and publishes its public half, without the seed", async () => {
    const { db, stores, config } = await setup();

    const result = await runSweep(config, db, stores, () => NOW);

    expect(result.key_ids).toHaveLength(1);
    const published = new TextDecoder().decode(
      (await stores.public_keys.load("token-public-keys")) ?? new Uint8Array(),
    );
    expect(published).toContain(result.key_ids[0]);
    expect(published).not.toContain("seed");
  });

  it("rotates a key that is due, and is safe to run twice", async () => {
    const { db, stores, config } = await setup();
    const first = await runSweep(config, db, stores, () => NOW);
    const again = await runSweep(config, db, stores, () => NOW + HOUR);
    expect(again.key_ids).toEqual(first.key_ids);

    const rotated = await runSweep(config, db, stores, () => NOW + 90 * DAY + HOUR / 2);
    expect(rotated.key_ids).toHaveLength(2);
    expect(rotated.key_ids).toContain(first.key_ids[0]);
  });
});

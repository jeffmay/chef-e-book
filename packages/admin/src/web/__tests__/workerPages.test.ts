import { Companion } from "@recipe-book/shared";
import { type } from "arktype";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { readRows } from "../../db/rows.ts";
import { consoleKit, type ConsoleKit } from "../../testing/consoleKit.ts";
import { authenticateAiWorker, listAiWorkers } from "../../workers/aiWorkers.ts";

const AuditAction = Companion("AuditAction", type({ action: "string", detail: "object" }));

const FORM = { name: "attic", models: "gemma4, llama3\ngemma4", max_concurrency: "2" } as const;

/** The one-time secret a page shows. */
function secretIn(html: string): string {
  const secret = /aiw_[A-Za-z0-9_-]+/.exec(html)?.[0];
  if (secret === undefined) throw new Error("The page showed no secret");
  return secret;
}

describe("the AI worker pages", () => {
  let kit: ConsoleKit;

  beforeEach(async () => {
    kit = await consoleKit();
    await kit.makeAdmin("root", ["owner/*"], { bootstrap: true });
    await kit.makeAdmin("matt", ["maintainer/*"]);
    await kit.makeAdmin("mo", ["monitor/*"]);
  });

  afterEach(() => kit.dispose());

  it("lets only owners add a worker, showing its secret once", async () => {
    const root = await kit.login("root");
    const matt = await kit.login("matt");

    await matt.post("/workers", FORM).expect(403);
    const made = await root.post("/workers", FORM).expect(200);

    const secret = secretIn(made.text);
    const [worker] = await listAiWorkers(kit.db);
    expect(worker).toMatchObject({
      name: "attic",
      models: ["gemma4", "llama3"],
      max_concurrency: 2,
      status: "down",
    });
    expect((await authenticateAiWorker(kit.db, secret))?.id).toBe(worker?.id);
    expect((await root.get(`/workers/${worker?.id}`).expect(200)).text).not.toContain(secret);
    expect((await root.get("/workers").expect(200)).text).not.toContain(secret);
  });

  it("refuses a taken name and a form that is not filled in right", async () => {
    const root = await kit.login("root");
    await root.post("/workers", FORM).expect(200);

    await root.post("/workers", FORM).expect(409);
    await root.post("/workers", { ...FORM, name: "b", models: " , " }).expect(400);
    await root.post("/workers", { ...FORM, name: "b", max_concurrency: "0" }).expect(400);
    await root.post("/workers", { ...FORM, name: "", max_concurrency: "1" }).expect(400);
    expect(await listAiWorkers(kit.db)).toHaveLength(1);
  });

  it("shows maintainers the list, without the page that changes workers, and monitors nothing", async () => {
    const root = await kit.login("root");
    await root.post("/workers", FORM).expect(200);
    const [worker] = await listAiWorkers(kit.db);

    const matt = await kit.login("matt");
    const list = await matt.get("/workers").expect(200);
    expect(list.text).toContain("attic");
    expect(list.text).toContain("gemma4, llama3");
    expect(list.text).not.toContain("New AI worker");
    await matt.get(`/workers/${worker?.id}`).expect(404);

    const mo = await kit.login("mo");
    await mo.get("/workers").expect(404);
  });

  it("edits a worker", async () => {
    const root = await kit.login("root");
    await root.post("/workers", FORM).expect(200);
    await root.post("/workers", { ...FORM, name: "cellar" }).expect(200);
    const [attic] = await listAiWorkers(kit.db);

    await root
      .post(`/workers/${attic?.id}`, { name: "cellar", models: "qwen", max_concurrency: "1" })
      .expect(409);
    await root
      .post(`/workers/${attic?.id}`, { name: "attic", models: "qwen", max_concurrency: "4" })
      .expect(303);

    expect(await listAiWorkers(kit.db)).toMatchObject([
      { name: "attic", models: ["qwen"], max_concurrency: 4 },
      { name: "cellar" },
    ]);
  });

  it("disables and enables a worker, which turns its secret off and on", async () => {
    const root = await kit.login("root");
    const secret = secretIn((await root.post("/workers", FORM).expect(200)).text);
    const [worker] = await listAiWorkers(kit.db);

    await root.post(`/workers/${worker?.id}/disable`).expect(303);
    expect(await authenticateAiWorker(kit.db, secret)).toBeUndefined();
    expect((await root.get(`/workers/${worker?.id}`).expect(200)).text).toContain("Enable");

    await root.post(`/workers/${worker?.id}/enable`).expect(303);
    expect((await authenticateAiWorker(kit.db, secret))?.id).toBe(worker?.id);
  });

  it("rotates the secret, which stops the old one and shows the new one once", async () => {
    const root = await kit.login("root");
    const old = secretIn((await root.post("/workers", FORM).expect(200)).text);
    const [worker] = await listAiWorkers(kit.db);
    const matt = await kit.login("matt");

    await matt.post(`/workers/${worker?.id}/rotate`).expect(403);
    const rotated = await root.post(`/workers/${worker?.id}/rotate`).expect(200);

    const next = secretIn(rotated.text);
    expect(next).not.toBe(old);
    expect(await authenticateAiWorker(kit.db, old)).toBeUndefined();
    expect((await authenticateAiWorker(kit.db, next))?.id).toBe(worker?.id);
  });

  it("answers 404 for a worker that does not exist", async () => {
    const root = await kit.login("root");
    await root.get("/workers/nothing-here").expect(404);
    await root.post("/workers/nothing-here/rotate").expect(404);
    await root.post("/workers/nothing-here/disable").expect(404);
  });

  it("records each change in the audit log, never a secret", async () => {
    const root = await kit.login("root");
    const secret = secretIn((await root.post("/workers", FORM).expect(200)).text);
    const [worker] = await listAiWorkers(kit.db);
    await root.post(`/workers/${worker?.id}/disable`).expect(303);
    await root.post(`/workers/${worker?.id}/enable`).expect(303);
    await root.post(`/workers/${worker?.id}/rotate`).expect(200);

    const log = await kit.db.query(
      "SELECT action, detail FROM audit_log WHERE target_kind = 'ai_worker' ORDER BY id",
    );

    expect(readRows(AuditAction, log.rows).map((row) => row.action)).toEqual([
      "ai_worker_created",
      "ai_worker_disabled",
      "ai_worker_enabled",
      "ai_worker_secret_rotated",
    ]);
    expect(JSON.stringify(log.rows)).not.toContain(secret);
  });

  it("lists the page in the console's header", async () => {
    const root = await kit.login("root");
    expect((await root.get("/").expect(200)).text).toContain('href="/workers"');
  });
});

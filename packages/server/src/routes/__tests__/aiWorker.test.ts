import {
  type AiJobId,
  aiJobSteps,
  applyAiJobEvent,
  createAiJob,
  createAiWorker,
  enqueueAiRequest,
  getAiJob,
  getAiRequest,
  getAiWorker,
  rotateAiWorkerSecret,
  setAiWorkerDisabled,
} from "@recipe-book/admin";
import { BookUserId, ClaimedRequest, fixedId, WORKER_CLAIM_WAIT_MAX_MS } from "@recipe-book/shared";
import request from "supertest";
import { describe, expect, it } from "vitest";
import { createAdminTestServer } from "../../testing/testServer.ts";

const ITEMS = { items: [{ id: "a", name: "Cheddar", candidates: [] }] };
const STEP = {
  model: "gemma4",
  system: "S",
  prompt: "P",
  answer: "{}",
  prompt_tokens: 40,
  answer_tokens: 5,
  started_at: 1,
  finished_at: 2,
};

async function setUp(models: readonly string[] = ["gemma4"], maxConcurrency = 1) {
  const server = await createAdminTestServer({ AI_REQUIRE_LICENSE: "false" });
  const made = await createAiWorker(
    server.adminDb,
    { name: "attic", models, max_concurrency: maxConcurrency },
    server.clock.now,
  );
  if (made === undefined) throw new Error("No worker");
  const call = (secret: string | undefined, path: string, body: object = {}) => {
    const req = request(server.app).post(`/ai/worker${path}`).send(body);
    return secret === undefined ? req : req.set("Authorization", `Bearer ${secret}`);
  };
  const newJob = () =>
    createAiJob(
      server.adminDb,
      {
        kind: "organize_ingredients",
        book_user_id: fixedId(BookUserId, "ada"),
        book_id: "book",
        model: "gemma4",
      },
      server.clock.now,
    );
  const queue = (jobId: AiJobId, model = "gemma4") =>
    enqueueAiRequest(
      server.adminDb,
      { job_id: jobId, kind: "organize_ingredients", payload: ITEMS, model },
      server.clock.now,
    );
  return { server, worker: made.worker, secret: made.secret, call, newJob, queue };
}

describe("the AI worker routes", () => {
  it("refuses a missing, malformed, unknown, rotated-away and disabled secret alike", async () => {
    const { server, worker, secret, call } = await setUp();

    await call(undefined, "/heartbeat", { loaded_models: [], running: [] }).expect(401);
    await call("aiw_nope", "/heartbeat", { loaded_models: [], running: [] }).expect(401);
    await request(server.app)
      .post("/ai/worker/heartbeat")
      .set("Authorization", `Basic ${secret}`)
      .send({ loaded_models: [], running: [] })
      .expect(401);
    await call(secret, "/heartbeat", { loaded_models: [], running: [] }).expect(200);

    await setAiWorkerDisabled(server.adminDb, worker.id, 1);
    await call(secret, "/heartbeat", { loaded_models: [], running: [] }).expect(401);
    await setAiWorkerDisabled(server.adminDb, worker.id, null);
    const next = await rotateAiWorkerSecret(server.adminDb, worker.id, 2);
    await call(secret, "/claim").expect(401);
    await call(next, "/claim").expect(204);
  });

  it("is not reachable with a user's access token", async () => {
    const { server } = await setUp();
    await request(server.app).post("/ai/worker/claim").expect(401);
  });

  it("marks the worker up on a heartbeat and records what its model server holds", async () => {
    const { server, worker, secret, call } = await setUp();

    const answer = await call(secret, "/heartbeat", {
      loaded_models: ["gemma4"],
      running: [],
    }).expect(200);

    expect(answer.body).toEqual({ cancel: [], nudged: false });
    expect(await getAiWorker(server.adminDb, worker.id)).toMatchObject({
      status: "up",
      loaded_models: ["gemma4"],
      last_heartbeat_at: server.clock.now,
    });
    await call(secret, "/heartbeat", { loaded_models: "gemma4" }).expect(400);
  });

  it("answers a claim with 204 when nothing waits, and with the request when one does", async () => {
    const { server, secret, call, newJob, queue } = await setUp();
    await call(secret, "/claim").expect(204);

    const jobId = await newJob();
    const queued = await queue(jobId);
    const claim = await call(secret, "/claim").expect(200);

    expect(ClaimedRequest.type(claim.body)).toEqual(claim.body);
    expect(claim.body).toEqual({
      id: queued.id,
      job_id: jobId,
      kind: "organize_ingredients",
      model: "gemma4",
      payload: ITEMS,
      attempts: 1,
    });
    expect(await getAiRequest(server.adminDb, queued.id)).toMatchObject({ state: "running" });
    // At its limit of one, it is given nothing more
    await queue(jobId);
    await call(secret, "/claim").expect(204);
  });

  it("waits for a request to arrive, and gives up when wait_ms has passed", async () => {
    const { server, secret, call, newJob, queue } = await setUp();
    const jobId = await newJob();

    // A request that arrives while a claim waits is handed over at its next look
    const waiting = call(secret, "/claim", { wait_ms: 5000 }).then((res) => res);
    await new Promise((resolve) => setTimeout(resolve, 50));
    const queued = await queue(jobId);
    expect((await waiting).body).toMatchObject({ id: queued.id });

    // The server's clock reaching the deadline ends a wait for nothing
    await call(secret, `/requests/${queued.id}/release`).expect(200);
    await server.adminDb.query("UPDATE ai_requests SET model = 'other'");
    const empty = call(secret, "/claim", { wait_ms: 5000 }).then((res) => res);
    await new Promise((resolve) => setTimeout(resolve, 50));
    server.clock.now += 10_000;
    expect((await empty).status).toBe(204);
  });

  it("refuses a wait longer than the longest allowed", async () => {
    const { secret, call } = await setUp();
    await call(secret, "/claim", { wait_ms: WORKER_CLAIM_WAIT_MAX_MS + 1 }).expect(400);
    await call(secret, "/claim", { wait_ms: -1 }).expect(400);
  });

  it("does not give a worker a request for a model it does not serve", async () => {
    const { secret, call, newJob, queue } = await setUp(["gemma4"]);
    await queue(await newJob(), "llama3");
    await call(secret, "/claim").expect(204);
  });

  it("takes an answer once, records its steps and tokens against the job, and drops a repeat", async () => {
    const { server, secret, call, newJob, queue } = await setUp();
    const jobId = await newJob();
    const queued = await queue(jobId);
    await call(secret, "/claim").expect(200);

    const first = await call(secret, `/requests/${queued.id}/answer`, {
      answer: { suggestions: [], skipped: [] },
      steps: [STEP, STEP],
    }).expect(200);
    const again = await call(secret, `/requests/${queued.id}/answer`, {
      error_reason: "timeout",
      steps: [STEP],
    }).expect(200);

    expect(first.body).toEqual({ accepted: true });
    expect(again.body).toEqual({ accepted: false });
    expect(await getAiRequest(server.adminDb, queued.id)).toMatchObject({
      state: "done",
      answer: { suggestions: [], skipped: [] },
    });
    expect(await getAiJob(server.adminDb, jobId)).toMatchObject({
      prompt_tokens: 80,
      answer_tokens: 10,
    });
    expect(await aiJobSteps(server.adminDb, jobId)).toHaveLength(2);
  });

  it("records a failure with its reason", async () => {
    const { server, secret, call, newJob, queue } = await setUp();
    const queued = await queue(await newJob());
    await call(secret, "/claim").expect(200);

    await call(secret, `/requests/${queued.id}/answer`, {
      error_reason: "unavailable",
      error: "Ollama is not reachable.",
      steps: [],
    }).expect(200);

    expect(await getAiRequest(server.adminDb, queued.id)).toMatchObject({
      state: "failed",
      error_reason: "unavailable",
    });
  });

  it("refuses an answer that says both or neither, a malformed one and an unknown request", async () => {
    const { secret, call, newJob, queue } = await setUp();
    const queued = await queue(await newJob());
    await call(secret, "/claim").expect(200);

    await call(secret, `/requests/${queued.id}/answer`, { steps: [] }).expect(400);
    await call(secret, `/requests/${queued.id}/answer`, {
      answer: {},
      error_reason: "timeout",
      steps: [],
    }).expect(400);
    await call(secret, `/requests/${queued.id}/answer`, {
      answer: {},
      steps: [{ model: 1 }],
    }).expect(400);
    await call(secret, `/requests/${queued.id}/answer`, {
      error_reason: "bogus",
      steps: [],
    }).expect(400);
    await call(secret, "/requests/not-an-id/answer", { answer: {}, steps: [] }).expect(404);
    await call(secret, "/requests/not-an-id/release").expect(404);
  });

  it("takes back a request when the worker releases it", async () => {
    const { server, secret, call, newJob, queue } = await setUp();
    const queued = await queue(await newJob());
    await call(secret, "/claim").expect(200);

    expect((await call(secret, `/requests/${queued.id}/release`).expect(200)).body).toEqual({
      released: true,
    });
    expect((await call(secret, `/requests/${queued.id}/release`).expect(200)).body).toEqual({
      released: false,
    });

    expect(await getAiRequest(server.adminDb, queued.id)).toMatchObject({ state: "queued" });
  });

  it("tells a worker to stop what an admin paused or stopped, and what it does not hold", async () => {
    const { server, secret, call, newJob, queue } = await setUp(["gemma4"], 2);
    const stoppedJob = await newJob();
    const keptJob = await newJob();
    const stopped = await queue(stoppedJob);
    const kept = await queue(keptJob);
    await call(secret, "/claim").expect(200);
    await call(secret, "/claim").expect(200);
    await applyAiJobEvent(server.adminDb, stoppedJob, "stop", server.clock.now);

    const answer = await call(secret, "/heartbeat", {
      loaded_models: [],
      running: [stopped.id, kept.id, "not-an-id"],
    }).expect(200);

    expect(new Set(answer.body.cancel)).toEqual(new Set([stopped.id, "not-an-id"]));
    expect(await getAiRequest(server.adminDb, stopped.id)).toMatchObject({
      state: "failed",
      error_reason: "stopped",
    });
    expect(await getAiRequest(server.adminDb, kept.id)).toMatchObject({
      state: "running",
      lease_expires_at: server.clock.now + 60_000,
    });
  });
});

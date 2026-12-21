import {
  addGroupMember,
  AiJobId,
  AiRequestId,
  applyAiJobEvent,
  assignLicense,
  createAiWorker,
  createGroup,
  type ContactMessage,
  type Db,
  endLicense,
  getAiRequest,
  getAiJob,
  insertServerUser,
  linkBookUser,
  recordWorkerHeartbeat,
  sweepAiQueue,
  UNLIMITED_LICENSE_KIND,
  WORKER_STALE_MS,
} from "@recipe-book/admin";
import { createWorker, createWorkerServerApi } from "@recipe-book/ai-worker";
import { fakeRunner, organizeEveryItem } from "@recipe-book/ai/testing";
import {
  AiRequestStatus,
  createUserServerApi,
  EnqueuedAiRequest,
  StartAiJobResponse,
  testUser,
} from "@recipe-book/shared";
import { afterEach, describe, expect, it } from "vitest";
import { testTransport } from "../../testing/testTransport.ts";
import {
  asUser,
  createAdminTestServer,
  ISSUER,
  type SignedIn,
  signUp,
  type TestServer,
} from "../../testing/testServer.ts";

type Server = TestServer & { adminDb: Db; outbox: ContactMessage[] };

const ORGANIZE = {
  items: [{ id: "a", name: "Cheddar Cheese", candidates: [{ id: "c", name: "Cheese" }] }],
};

async function setUp() {
  const server: Server = await createAdminTestServer({ AI_ENGINE: "workers" });
  const ada = await signUp(server, testUser("ada", "Ada"), "ada");
  const bob = await signUp(server, testUser("bob", "Bob"), "bob");
  const now = server.clock.now;
  const user = await insertServerUser(server.adminDb, { username: "ada" }, now);
  await linkBookUser(server.adminDb, ada.user.user_id, user.id, "admin", now);
  const group = await createGroup(server.adminDb, "Family", undefined, now);
  if (group === undefined) throw new Error("No group");
  await addGroupMember(server.adminDb, group.id, user.id, undefined, now);
  const license = await assignLicense(server.adminDb, {
    group_id: group.id,
    license_kind_id: UNLIMITED_LICENSE_KIND,
    starts_at: 1,
  });
  return { server, ada, bob, license };
}

/** A worker for `models`, up as of now, with the secret it presents. */
async function workerUp(server: Server, models: string[] = ["gemma4"], name = "attic") {
  const made = await createAiWorker(
    server.adminDb,
    { name, models, max_concurrency: 1 },
    server.clock.now,
  );
  if (made === undefined) throw new Error("No worker");
  await recordWorkerHeartbeat(server.adminDb, made.worker.id, models, server.clock.now);
  return made;
}

async function startedJob(server: Server, who: SignedIn): Promise<AiJobId> {
  const started = await asUser(server, who, "post", "/ai/jobs")
    .send({ kind: "organize_ingredients", book_id: "book-1" })
    .expect(201);
  return AiJobId.type.assert(StartAiJobResponse.type.assert(started.body).job_id);
}

const submit = (server: Server, who: SignedIn, jobId?: string) =>
  asUser(server, who, "post", "/ai/organize-ingredients").send({
    ...ORGANIZE,
    ...(jobId !== undefined && { job_id: jobId }),
  });

const poll = (server: Server, who: SignedIn, id: string) =>
  asUser(server, who, "get", `/ai/requests/${id}`);

// Each test signs two users up (post-quantum keys), which takes seconds on a CI runner
describe("AI requests queued for workers", { timeout: 30_000 }, () => {
  let server: Server | undefined;

  afterEach(async () => {
    await server?.adminDb.close();
    server = undefined;
  });

  it("reports whether a worker that is up serves the model", async () => {
    const setup = await setUp();
    server = setup.server;
    const status = () => asUser(server!, setup.ada, "get", "/ai/status");

    expect((await status()).body).toMatchObject({
      available: false,
      engine: "workers",
      model: "gemma4",
      reason: "No AI worker is running.",
      jobs: true,
    });

    await workerUp(server, ["llama3"], "attic");
    expect((await status()).body.reason).toBe("No AI worker that is running serves gemma4.");

    await workerUp(server, ["gemma4"], "cellar");
    expect((await status()).body).toMatchObject({ available: true, engine: "workers" });

    // Workers that stop sending heartbeats stop counting
    server.clock.now += WORKER_STALE_MS + 1;
    expect((await status()).body.available).toBe(false);
  });

  it("queues a licensed job's request for a worker, answering 202, and has it polled to the answer", async () => {
    const setup = await setUp();
    server = setup.server;
    const worker = await workerUp(server);
    const jobId = await startedJob(server, setup.ada);

    const queued = await submit(server, setup.ada, jobId).expect(202);

    const { request_id } = EnqueuedAiRequest.type.assert(queued.body);
    expect(await getAiRequest(server.adminDb, AiRequestId.type.assert(request_id))).toMatchObject({
      state: "queued",
      kind: "organize_ingredients",
      model: "gemma4",
      preferred_worker_id: worker.worker.id,
      payload: { ...ORGANIZE, job_id: jobId },
    });
    expect((await poll(server, setup.ada, request_id)).body).toEqual({
      id: request_id,
      state: "queued",
    });

    // A real worker, talking to this server's own routes
    const { runner } = fakeRunner(organizeEveryItem);
    const stop = new AbortController();
    const running = createWorker({
      api: createWorkerServerApi({
        url: "http://sync.test",
        secret: worker.secret,
        fetch: (input, init) => Promise.resolve(server!.fetch(new Request(input, init))),
      }),
      runners: new Map([["gemma4", runner]]),
      maxConcurrency: 1,
      heartbeatMs: 20,
      claimWaitMs: 1000,
    }).run(stop.signal);
    let status = AiRequestStatus.type.assert((await poll(server, setup.ada, request_id)).body);
    for (let i = 0; i < 400 && status.state !== "done"; i++) {
      await new Promise((resolve) => setTimeout(resolve, 10));
      status = AiRequestStatus.type.assert((await poll(server, setup.ada, request_id)).body);
    }
    stop.abort();
    await running;

    expect(status).toEqual({
      id: request_id,
      state: "done",
      answer: {
        suggestions: [{ item_id: "a", decision: "existing", parent_id: "c" }],
        skipped: [],
      },
    });
    expect(await getAiJob(server.adminDb, jobId)).toMatchObject({ prompt_tokens: 100 });
  });

  it("needs a job, a login and a worker that is up for the model", async () => {
    const setup = await setUp();
    server = setup.server;
    const jobId = await startedJob(server, setup.ada);

    expect((await submit(server, setup.ada).expect(403)).body).toMatchObject({
      reason: "unlicensed",
    });
    expect((await submit(server, setup.ada, jobId).expect(503)).body).toMatchObject({
      reason: "unavailable",
      error: "No AI worker is running for gemma4.",
    });
    await workerUp(server, ["llama3"]);
    await submit(server, setup.ada, jobId).expect(503);
    await submit(server, setup.bob, jobId).expect(404);
    const { default: request } = await import("supertest");
    await request(server.app).post("/ai/organize-ingredients").send(ORGANIZE).expect(403);
    await request(server.app)
      .post("/ai/organize-ingredients")
      .send({ ...ORGANIZE, job_id: jobId })
      .expect(401);
  });

  it("refuses a request for a job an admin has paused or stopped", async () => {
    const setup = await setUp();
    server = setup.server;
    await workerUp(server);
    const jobId = await startedJob(server, setup.ada);

    await applyAiJobEvent(server.adminDb, jobId, "pause", server.clock.now);
    expect((await submit(server, setup.ada, jobId).expect(409)).body).toMatchObject({
      reason: "paused",
    });
    await applyAiJobEvent(server.adminDb, jobId, "stop", server.clock.now);
    expect((await submit(server, setup.ada, jobId).expect(409)).body).toMatchObject({
      reason: "stopped",
    });
  });

  it("ends a waiting request when its job is paused, so the app is told", async () => {
    const setup = await setUp();
    server = setup.server;
    await workerUp(server);
    const jobId = await startedJob(server, setup.ada);
    const { request_id } = EnqueuedAiRequest.type.assert(
      (await submit(server, setup.ada, jobId).expect(202)).body,
    );

    await applyAiJobEvent(server.adminDb, jobId, "pause", server.clock.now);

    expect((await poll(server, setup.ada, request_id)).body).toMatchObject({
      id: request_id,
      state: "failed",
      reason: "paused",
      error: expect.stringContaining("paused"),
    });
  });

  it("shows a request only to the job's own user", async () => {
    const setup = await setUp();
    server = setup.server;
    await workerUp(server);
    const jobId = await startedJob(server, setup.ada);
    const { request_id } = EnqueuedAiRequest.type.assert(
      (await submit(server, setup.ada, jobId).expect(202)).body,
    );

    await poll(server, setup.bob, request_id).expect(404);
    await poll(server, setup.ada, "nope").expect(404);
  });

  it("fails a queued request at claim when its license has ended since", async () => {
    const setup = await setUp();
    server = setup.server;
    const worker = await workerUp(server);
    const jobId = await startedJob(server, setup.ada);
    const { request_id } = EnqueuedAiRequest.type.assert(
      (await submit(server, setup.ada, jobId).expect(202)).body,
    );
    await endLicense(server.adminDb, setup.license, server.clock.now);
    server.clock.now += 1;

    const claim = await server.fetch(
      new Request("http://sync.test/ai/worker/claim", {
        method: "POST",
        headers: { Authorization: `Bearer ${worker.secret}`, "Content-Type": "application/json" },
        body: JSON.stringify({}),
      }),
    );

    expect(claim.status).toBe(204);
    expect((await poll(server, setup.ada, request_id)).body).toMatchObject({
      state: "failed",
      reason: "unlicensed",
    });
  });

  it("tells the app when no worker ever picks a request up", async () => {
    const setup = await setUp();
    server = setup.server;
    await workerUp(server);
    const jobId = await startedJob(server, setup.ada);
    const { request_id } = EnqueuedAiRequest.type.assert(
      (await submit(server, setup.ada, jobId).expect(202)).body,
    );

    // The worker goes quiet for good, and the sweep sees it
    server.clock.now += 10 * 60_000;
    await sweepAiQueue(server.adminDb, server.clock.now);

    expect((await poll(server, setup.ada, request_id)).body).toMatchObject({
      state: "failed",
      reason: "unavailable",
      error: "No AI worker is available for gemma4.",
    });
  });

  it("is waited for by the app's own client, which gets the same answer a synchronous server gives", async () => {
    const setup = await setUp();
    server = setup.server;
    const worker = await workerUp(server);
    const jobId = await startedJob(server, setup.ada);
    // The app's client, with the session cookies a browser would hold
    const jar = new Map(
      setup.ada.cookie.split("; ").map((pair) => {
        const eq = pair.indexOf("=");
        return [pair.slice(0, eq), pair.slice(eq + 1)] as const;
      }),
    );
    const api = createUserServerApi({
      server: ISSUER,
      clientId: "chefe-web",
      transport: testTransport(server, jar),
      userId: setup.ada.user.user_id,
      aiPollMs: 10,
    });
    const { runner } = fakeRunner(organizeEveryItem);
    const stop = new AbortController();
    const running = createWorker({
      api: createWorkerServerApi({
        url: "http://sync.test",
        secret: worker.secret,
        fetch: (input, init) => Promise.resolve(server!.fetch(new Request(input, init))),
      }),
      runners: new Map([["gemma4", runner]]),
      maxConcurrency: 1,
      heartbeatMs: 20,
      claimWaitMs: 1000,
    }).run(stop.signal);
    const states: string[] = [];

    const result = await api.organizeIngredients(
      { ...ORGANIZE, job_id: jobId },
      undefined,
      (state) => states.push(state),
    );
    stop.abort();
    await running;

    expect(result).toEqual({
      ok: true,
      value: { suggestions: [{ item_id: "a", decision: "existing", parent_id: "c" }], skipped: [] },
    });
    expect(states[0]).toBe("queued");
  });
});

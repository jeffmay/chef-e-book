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
  getAiWorker,
  getAiJob,
  insertServerUser,
  linkBookUser,
  QUEUE_TIMEOUT_MS,
  recordWorkerHeartbeat,
  sweepAiQueue,
  UNLIMITED_LICENSE_KIND,
  WORKER_STALE_MS,
  claimAiRequest,
  listAiWorkers,
} from "@recipe-book/admin";
import {
  createNudgeHandler,
  createWakeRelayHandler,
  createWorker,
  createWorkerServerApi,
} from "@recipe-book/ai-worker";
import { fakeRunner, organizeEveryItem } from "@recipe-book/ai/testing";
import {
  AiRequestStatus,
  createUserServerApi,
  EnqueuedAiRequest,
  StartAiJobResponse,
  testUser,
  nudgeKey,
} from "@recipe-book/shared";
import { afterEach, describe, expect, it } from "vitest";
import { testTransport } from "../../testing/testTransport.ts";
import { RENUDGE_MS } from "../ai.ts";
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

async function setUp(options: { nudgeFetch?: typeof fetch } = {}) {
  const server: Server = await createAdminTestServer({ AI_ENGINE: "workers" }, options);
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

const NUDGE_URL = "https://attic.example.ts.net/";

describe("workers the server nudges", { timeout: 30_000 }, () => {
  let server: Server | undefined;
  const stops: (() => Promise<void>)[] = [];

  afterEach(async () => {
    await Promise.all(stops.splice(0).map((stop) => stop()));
    await server?.adminDb.close();
    server = undefined;
  });

  /**
   * A server, and a worker with a nudge address. Nudges reach `handler` (none while the worker is
   * "off"), as they would through the public address.
   */
  async function nudged() {
    const network: {
      handler: ((request: Request) => Promise<Response>) | undefined;
      nudges: number;
    } = { handler: undefined, nudges: 0 };
    const setup = await setUp({
      nudgeFetch: (input, init) => {
        network.nudges += 1;
        return network.handler === undefined
          ? Promise.reject(new Error("Nothing is listening"))
          : network.handler(new Request(input, init));
      },
    });
    server = setup.server;
    const made = await createAiWorker(
      server.adminDb,
      { name: "attic", models: ["gemma4"], max_concurrency: 1, nudge_url: NUDGE_URL },
      server.clock.now,
    );
    if (made === undefined) throw new Error("No worker");
    return { ...setup, server, network, worker: made };
  }

  /** Runs a real, nudgeable worker against the server, counting what it asks. */
  function run(setup: Awaited<ReturnType<typeof nudged>>) {
    const { server: at, worker: made, network } = setup;
    const calls: string[] = [];
    const worker = createWorker({
      api: createWorkerServerApi({
        url: "http://sync.test",
        secret: made.secret,
        fetch: (input, init) => {
          const request = new Request(input, init);
          calls.push(new URL(request.url).pathname.replace("/ai/worker/", ""));
          return Promise.resolve(at.fetch(request));
        },
      }),
      runners: new Map([["gemma4", fakeRunner(organizeEveryItem).runner]]),
      maxConcurrency: 1,
      heartbeatMs: 20,
      claimWaitMs: 1000,
      nudgeable: true,
    });
    const stop = new AbortController();
    const running = worker.run(stop.signal);
    stops.push(async () => {
      stop.abort();
      await running;
    });
    network.handler = createNudgeHandler({
      secret: made.secret,
      onNudge: worker.nudge,
      now: () => at.clock.now,
    });
    return calls;
  }

  const until = async (done: () => boolean | Promise<boolean>) => {
    for (let i = 0; i < 400 && !(await done()); i++) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    expect(await done()).toBe(true);
  };

  it("asks nothing while idle, and runs a request as soon as it is nudged", async () => {
    const setup = await nudged();
    const { server: at, ada } = setup;
    const jobId = await startedJob(at, ada);
    const calls = run(setup);
    // It checks in, finds nothing, and goes quiet
    await until(() => calls.includes("heartbeat") && calls.includes("claim"));
    const quietFrom = calls.length;
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(calls.slice(quietFrom)).toEqual([]);

    // Long after its last heartbeat: the answer to the nudge says it is still there
    at.clock.now += 10 * 60_000;
    const { request_id } = EnqueuedAiRequest.type.assert(
      (await submit(at, ada, jobId).expect(202)).body,
    );

    await until(async () => (await poll(at, ada, request_id)).body.state === "done");
  });

  it("refuses at once when the only worker does not answer its nudge", async () => {
    const { server: at, ada, worker } = await nudged();
    const jobId = await startedJob(at, ada);

    expect((await submit(at, ada, jobId).expect(503)).body).toMatchObject({
      reason: "unavailable",
      error: "No AI worker is running for gemma4.",
    });
    expect(await getAiWorker(at.adminDb, worker.worker.id)).toMatchObject({
      status: "down",
      unreachable_since: at.clock.now,
    });
  });

  it("nudges again as the app polls, and in the end tells it nothing is there", async () => {
    const setup = await nudged();
    const { server: at, ada, worker, network } = setup;
    const jobId = await startedJob(at, ada);
    // Answers, but never asks for work
    network.handler = createNudgeHandler({
      secret: worker.secret,
      onNudge: () => Promise.resolve({ loaded_models: [], running: [] }),
      now: () => at.clock.now,
    });
    const { request_id } = EnqueuedAiRequest.type.assert(
      (await submit(at, ada, jobId).expect(202)).body,
    );
    expect(network.nudges).toBe(1);

    await poll(at, ada, request_id);
    expect(network.nudges).toBe(1);
    at.clock.now += RENUDGE_MS;
    await poll(at, ada, request_id);
    expect(network.nudges).toBe(2);

    // The worker goes away, and the request has waited too long
    network.handler = undefined;
    at.clock.now += QUEUE_TIMEOUT_MS;
    expect((await poll(at, ada, request_id)).body).toMatchObject({
      state: "failed",
      reason: "unavailable",
      error: "No AI worker is available for gemma4.",
    });
  });

  it("nudges a quiet worker to say whether AI is available", async () => {
    const { server: at, ada, network, worker } = await nudged();
    const status = async () => (await asUser(at, ada, "get", "/ai/status")).body;
    expect(await status()).toMatchObject({ available: false });

    network.handler = createNudgeHandler({
      secret: worker.secret,
      onNudge: () => Promise.resolve({ loaded_models: ["gemma4"], running: [] }),
      now: () => at.clock.now,
    });
    expect(await status()).toMatchObject({ available: true });
    const asked = network.nudges;
    // Heard from a moment ago, so there is no need to ask again
    await status();
    expect(network.nudges).toBe(asked);
  });
});

describe("a worker whose machine sleeps", { timeout: 30_000 }, () => {
  let server: Server | undefined;
  const stops: (() => Promise<void>)[] = [];

  afterEach(async () => {
    await Promise.all(stops.splice(0).map((stop) => stop()));
    await server?.adminDb.close();
    server = undefined;
  });

  /**
   * A server whose only worker is behind a real wake relay. The machine answers once `bootUp` has
   * run a real worker on it; `wakes` counts what the relay asked of UpSnap.
   */
  async function sleeping(options: { can_wake?: boolean } = {}) {
    const machine: {
      handler: ((request: Request) => Promise<Response>) | undefined;
      wakes: number;
      relay: ((request: Request) => Promise<Response>) | undefined;
    } = { handler: undefined, wakes: 0, relay: undefined };
    const setup = await setUp({
      nudgeFetch: (input, init) =>
        machine.relay === undefined
          ? Promise.reject(new Error("Nothing is listening"))
          : machine.relay(new Request(input, init)),
    });
    const at = setup.server;
    server = at;
    const made = await createAiWorker(
      at.adminDb,
      {
        name: "attic",
        models: ["gemma4"],
        max_concurrency: 1,
        nudge_url: NUDGE_URL,
        can_wake: options.can_wake ?? true,
        wake_timeout_seconds: 60,
      },
      at.clock.now,
    );
    if (made === undefined) throw new Error("No worker");
    machine.relay = createWakeRelayHandler({
      key: nudgeKey(made.secret),
      targetUrl: NUDGE_URL,
      wake: () => {
        machine.wakes += 1;
        return Promise.resolve();
      },
      fetch: (input, init) =>
        machine.handler === undefined
          ? Promise.reject(new Error("Asleep"))
          : machine.handler(new Request(input, init)),
      now: () => at.clock.now,
    });

    function bootUp() {
      const worker = createWorker({
        api: createWorkerServerApi({
          url: "http://sync.test",
          secret: made?.secret ?? "",
          fetch: (input, init) => Promise.resolve(at.fetch(new Request(input, init))),
        }),
        runners: new Map([["gemma4", fakeRunner(organizeEveryItem).runner]]),
        maxConcurrency: 1,
        heartbeatMs: 20,
        claimWaitMs: 1000,
        nudgeable: true,
      });
      const stop = new AbortController();
      const running = worker.run(stop.signal);
      stops.push(async () => {
        stop.abort();
        await running;
      });
      machine.handler = createNudgeHandler({
        secret: made?.secret ?? "",
        onNudge: worker.nudge,
        now: () => at.clock.now,
      });
    }

    return { ...setup, server: at, machine, bootUp, worker: made.worker };
  }

  it("is woken for a request, which waits for it and then runs", async () => {
    const { server: at, ada, machine, bootUp, worker } = await sleeping();
    const jobId = await startedJob(at, ada);

    const { request_id } = EnqueuedAiRequest.type.assert(
      (await submit(at, ada, jobId).expect(202)).body,
    );
    expect(machine.wakes).toBe(1);
    expect(await getAiWorker(at.adminDb, worker.id)).toMatchObject({
      status: "down",
      waking_since: at.clock.now,
      unreachable_since: null,
    });
    expect((await poll(at, ada, request_id)).body.state).toBe("queued");

    bootUp();
    at.clock.now += RENUDGE_MS;
    for (let i = 0; i < 400; i++) {
      if ((await poll(at, ada, request_id)).body.state === "done") break;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    expect((await poll(at, ada, request_id)).body.state).toBe("done");
    expect(await getAiWorker(at.adminDb, worker.id)).toMatchObject({ waking_since: null });
  });

  it("gives up on a machine that never wakes, and tries again for the next request", async () => {
    const { server: at, ada, machine } = await sleeping();
    const jobId = await startedJob(at, ada);
    const { request_id } = EnqueuedAiRequest.type.assert(
      (await submit(at, ada, jobId).expect(202)).body,
    );

    at.clock.now += QUEUE_TIMEOUT_MS + 1;
    expect((await poll(at, ada, request_id)).body).toMatchObject({
      state: "failed",
      reason: "unavailable",
    });
    expect(machine.wakes).toBe(1);

    await submit(at, ada, jobId).expect(202);
    expect(machine.wakes).toBe(2);
  });

  it("counts as available, and is woken when the app asks", async () => {
    const { server: at, ada, machine } = await sleeping();

    expect((await asUser(at, ada, "get", "/ai/status")).body).toMatchObject({ available: true });
    expect(machine.wakes).toBe(1);
  });

  it("is left asleep when it may not be woken", async () => {
    const { server: at, ada, machine } = await sleeping({ can_wake: false });
    const jobId = await startedJob(at, ada);

    expect((await asUser(at, ada, "get", "/ai/status")).body).toMatchObject({ available: false });
    expect((await submit(at, ada, jobId).expect(503)).body).toMatchObject({
      reason: "unavailable",
    });
    expect(machine.wakes).toBe(0);
  });
});

describe("waking in order", { timeout: 30_000 }, () => {
  let server: Server | undefined;

  afterEach(async () => {
    await server?.adminDb.close();
    server = undefined;
  });

  /**
   * A server with two workers behind nudge addresses, `first` ahead of `second`. `awake` says whose
   * machines answer, `woken` which were woken, in order, and `nudged` which were reached.
   */
  async function twoWorkers() {
    const awake = new Set<string>();
    const broken = new Set<string>();
    const woken: string[] = [];
    const nudged: string[] = [];
    const relays = new Map<string, (request: Request) => Promise<Response>>();
    const setup = await setUp({
      nudgeFetch: (input, init) => {
        const request = new Request(input, init);
        const relay = relays.get(request.url);
        return relay === undefined
          ? Promise.reject(new Error("Nothing is listening"))
          : relay(request);
      },
    });
    const at = setup.server;
    server = at;
    for (const [priority, name] of ["first", "second"].entries()) {
      const url = `https://${name}.example.ts.net/`;
      const made = await createAiWorker(
        at.adminDb,
        {
          name,
          models: ["gemma4"],
          max_concurrency: 1,
          priority: priority + 1,
          nudge_url: url,
          can_wake: true,
          wake_timeout_seconds: 60,
        },
        at.clock.now,
      );
      if (made === undefined) throw new Error("No worker");
      const handler = createNudgeHandler({
        secret: made.secret,
        onNudge: () => {
          nudged.push(name);
          return Promise.resolve({ loaded_models: [], running: [] });
        },
        now: () => at.clock.now,
      });
      relays.set(
        url,
        createWakeRelayHandler({
          key: nudgeKey(made.secret),
          targetUrl: url,
          wake: () => {
            if (broken.has(name)) return Promise.reject(new Error("UpSnap refused"));
            woken.push(name);
            return Promise.resolve();
          },
          fetch: (input, init) =>
            awake.has(name)
              ? handler(new Request(input, init))
              : Promise.reject(new Error("Asleep")),
          now: () => at.clock.now,
        }),
      );
    }
    const jobId = await startedJob(at, setup.ada);
    const request = async () =>
      EnqueuedAiRequest.type.assert((await submit(at, setup.ada, jobId).expect(202)).body)
        .request_id;
    return { ...setup, server: at, awake, broken, woken, nudged, request };
  }

  it("wakes the first, and the next only once the first has had its whole timeout", async () => {
    const { server: at, ada, woken, request } = await twoWorkers();
    const id = await request();
    expect(woken).toEqual(["first"]);
    expect((await poll(at, ada, id)).body).toMatchObject({ state: "queued", waking: "first" });

    at.clock.now += 60_000;
    await poll(at, ada, id);
    expect(woken).not.toContain("second");

    at.clock.now += RENUDGE_MS;
    expect((await poll(at, ada, id)).body).toMatchObject({ state: "queued", waking: "second" });
    expect(woken.at(-1)).toBe("second");
  });

  it("wakes the next at once when the first one's wake cannot be sent", async () => {
    const { broken, woken, request } = await twoWorkers();
    broken.add("first");

    await request();

    expect(woken).toEqual(["second"]);
  });

  it("wakes nothing while one that is up has room", async () => {
    const { awake, woken, nudged, request } = await twoWorkers();
    awake.add("second");

    await request();

    expect(nudged).toEqual(["second"]);
    expect(woken).toEqual([]);
  });

  it("gives the work to the first that is up, and leaves the rest alone", async () => {
    const { awake, woken, nudged, request } = await twoWorkers();
    awake.add("first").add("second");

    await request();

    expect(nudged).toEqual(["first"]);
    expect(woken).toEqual([]);
  });

  it("wakes the next when the one that is up is full", async () => {
    const { server: at, awake, woken, request } = await twoWorkers();
    awake.add("first");
    const busy = await request();
    const [first] = await listAiWorkers(at.adminDb);
    if (first === undefined) throw new Error("No worker");
    expect(await claimAiRequest(at.adminDb, first, at.clock.now)).toMatchObject({ id: busy });

    await request();

    expect(woken).toEqual(["second"]);
  });

  it("wakes only the first in order when the app asks whether AI is there", async () => {
    const { server: at, ada, woken } = await twoWorkers();

    expect((await asUser(at, ada, "get", "/ai/status")).body).toMatchObject({ available: true });
    expect((await asUser(at, ada, "get", "/ai/status")).body).toMatchObject({ available: true });

    expect(new Set(woken)).toEqual(new Set(["first"]));
  });
});

import {
  aiJobSteps,
  AiJobId,
  addGroupMember,
  assignLicense,
  createGroup,
  createLicenseKind,
  type Db,
  getAiJob,
  insertServerUser,
  linkBookUser,
  applyAiJobEvent,
  type ContactMessage,
  type LicenseKindId,
  UNLIMITED_LICENSE_KIND,
} from "@recipe-book/admin";
import { StartAiJobResponse, testUser } from "@recipe-book/shared";
import request from "supertest";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AiRunnerError } from "../../ai/aiRunner.ts";
import { FAKE_ANSWER_TOKENS, FAKE_PROMPT_TOKENS, fakeRunner } from "../../testing/fakeAiRunner.ts";
import {
  asUser,
  createAdminTestServer,
  type SignedIn,
  signUp,
  type TestServer,
} from "../../testing/testServer.ts";

type Server = TestServer & { adminDb: Db; outbox: ContactMessage[] };

const ORGANIZE = {
  items: [{ id: "a", name: "Cheddar Cheese", candidates: [{ id: "c", name: "Cheese" }] }],
};
const MODEL_ANSWER = { answers: [{ item: 1, decision: "existing", candidate: 1 }] };

/** A server whose fake model answers with `reply`, and two signed-up book users. */
async function setUp(
  options: { env?: Record<string, string>; reply?: () => unknown | Promise<unknown> } = {},
) {
  const { runner, prompts } = fakeRunner(options.reply ?? (() => MODEL_ANSWER));
  const server: Server = await createAdminTestServer(options.env, { aiRunner: runner });
  const ada = await signUp(server, testUser("ada", "Ada"), "ada");
  const bob = await signUp(server, testUser("bob", "Bob"), "bob");
  return { server, ada, bob, prompts };
}

/** Links `who` to a new server user in a group holding a license of `kind`. */
async function license(
  server: Server,
  who: SignedIn,
  name: string,
  kind: LicenseKindId = UNLIMITED_LICENSE_KIND,
) {
  const now = server.clock.now;
  const user = await insertServerUser(server.adminDb, { username: name }, now);
  await linkBookUser(server.adminDb, who.user.user_id, user.id, "admin", now);
  const group = await createGroup(server.adminDb, `${name}'s family`, undefined, now);
  if (group === undefined) throw new Error("No group");
  await addGroupMember(server.adminDb, group.id, user.id, undefined, now);
  await assignLicense(server.adminDb, { group_id: group.id, license_kind_id: kind, starts_at: 1 });
  return group.id;
}

function startJob(server: Server, who: SignedIn) {
  return asUser(server, who, "post", "/ai/jobs").send({
    kind: "organize_ingredients",
    book_id: "book-1",
    book_name: "Ada's book",
  });
}

async function startedJob(server: Server, who: SignedIn): Promise<AiJobId> {
  const started = await startJob(server, who).expect(201);
  return AiJobId.type.assert(StartAiJobResponse.type.assert(started.body).job_id);
}

function organize(server: Server, who: SignedIn, jobId?: string) {
  return asUser(server, who, "post", "/ai/organize-ingredients").send({
    ...ORGANIZE,
    ...(jobId !== undefined && { job_id: jobId }),
  });
}

describe("server AI jobs", () => {
  let server: Server | undefined;

  afterEach(async () => {
    vi.restoreAllMocks();
    await server?.adminDb.close();
    server = undefined;
  });

  it("refuses a book user without a license, and a step without a job", async () => {
    const setup = await setUp();
    server = setup.server;

    const refused = await startJob(server, setup.ada).expect(403);
    expect(refused.body).toMatchObject({ reason: "unlicensed" });
    const step = await organize(server, setup.ada).expect(403);
    expect(step.body).toMatchObject({ reason: "unlicensed" });
    expect(setup.prompts).toEqual([]);
    // Logging in is needed to start one at all
    await request(server.app).post("/ai/jobs").send({}).expect(401);
  });

  it("runs a licensed job's steps and records each prompt, answer and what it used", async () => {
    const setup = await setUp();
    server = setup.server;
    await license(server, setup.ada, "Ada");

    const started = await startJob(server, setup.ada).expect(201);
    expect(started.body).toMatchObject({ group_name: "Ada's family", license_name: "unlimited" });
    const jobId = AiJobId.type.assert(started.body.job_id);
    const answered = await organize(server, setup.ada, jobId).expect(200);

    expect(answered.body.suggestions).toEqual([
      { item_id: "a", decision: "existing", parent_id: "c" },
    ]);
    const steps = await aiJobSteps(server.adminDb, jobId);
    expect(steps).toHaveLength(1);
    expect(steps[0]).toMatchObject({
      model: "fake",
      prompt: setup.prompts[0],
      answer: JSON.stringify(MODEL_ANSWER),
      total_ms: 1500,
      load_ms: 200,
      error_reason: null,
    });
    expect(steps[0]?.system).toContain("ingredient");
    expect(await getAiJob(server.adminDb, jobId)).toMatchObject({
      book_id: "book-1",
      book_name: "Ada's book",
      model: "fake",
      prompt_tokens: FAKE_PROMPT_TOKENS,
      answer_tokens: FAKE_ANSWER_TOKENS,
    });

    await asUser(server, setup.ada, "post", `/ai/jobs/${jobId}/finish`).send({}).expect(200);
    expect((await getAiJob(server.adminDb, jobId))?.state).toBe("done");
    const after = await organize(server, setup.ada, jobId).expect(409);
    expect(after.body).toMatchObject({ reason: "stopped" });
  });

  it("refuses steps of a paused job until it is resumed, and of a stopped one for good", async () => {
    const setup = await setUp();
    server = setup.server;
    await license(server, setup.ada, "Ada");
    const jobId = await startedJob(server, setup.ada);

    await applyAiJobEvent(server.adminDb, jobId, "pause", server.clock.now);
    const paused = await organize(server, setup.ada, jobId).expect(409);
    expect(paused.body).toMatchObject({ reason: "paused" });

    await applyAiJobEvent(server.adminDb, jobId, "resume", server.clock.now);
    await organize(server, setup.ada, jobId).expect(200);

    await applyAiJobEvent(server.adminDb, jobId, "stop", server.clock.now);
    const stopped = await organize(server, setup.ada, jobId).expect(409);
    expect(stopped.body).toMatchObject({ reason: "stopped" });
    expect(setup.prompts).toHaveLength(1);
  });

  it("stops a step in flight when an admin stops its job", async () => {
    let release = () => {};
    let started = () => {};
    const inFlight = new Promise<void>((resolve) => (started = resolve));
    const setup = await setUp({
      reply: () =>
        new Promise((resolve) => {
          release = () => resolve(MODEL_ANSWER);
          started();
        }),
    });
    server = setup.server;
    await license(server, setup.ada, "Ada");
    const jobId = await startedJob(server, setup.ada);

    const answer = organize(server, setup.ada, jobId).then((response) => response);
    await inFlight;
    expect(server.aiJobs.runningSteps).toBe(1);
    await applyAiJobEvent(server.adminDb, jobId, "stop", server.clock.now);
    server.aiJobs.stop(jobId);
    release();

    const response = await answer;
    expect(response.status).toBe(409);
    expect(response.body).toMatchObject({ reason: "stopped" });
    expect(server.aiJobs.runningSteps).toBe(0);
    expect((await aiJobSteps(server.adminDb, jobId))[0]).toMatchObject({
      error_reason: "stopped",
    });
  });

  it("records a failed step and leaves it out of the answer", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const setup = await setUp({
      reply: () => {
        throw new AiRunnerError("unavailable", "Ollama is not reachable from the server.");
      },
    });
    server = setup.server;
    await license(server, setup.ada, "Ada");
    const jobId = await startedJob(server, setup.ada);

    const failed = await organize(server, setup.ada, jobId).expect(503);

    expect(failed.body).toMatchObject({ reason: "unavailable" });
    expect((await aiJobSteps(server.adminDb, jobId))[0]).toMatchObject({
      error_reason: "unavailable",
      answer: null,
    });
  });

  it("keeps each book user to their own jobs", async () => {
    const setup = await setUp();
    server = setup.server;
    await license(server, setup.ada, "Ada");
    await license(server, setup.bob, "Bob");
    const jobId = await startedJob(server, setup.ada);

    await organize(server, setup.bob, jobId).expect(404);
    await asUser(server, setup.bob, "post", `/ai/jobs/${jobId}/finish`).send({}).expect(404);
    await request(server.app)
      .post("/ai/organize-ingredients")
      .send({ ...ORGANIZE, job_id: jobId })
      .expect(401);
    expect(setup.prompts).toEqual([]);
  });

  it("refuses a job past the license's limits", async () => {
    const setup = await setUp();
    server = setup.server;
    const kind = await createLicenseKind(
      server.adminDb,
      {
        name: "one a month",
        description: "",
        max_jobs_per_month: 1,
        max_tokens_per_month: null,
        max_concurrent_jobs: null,
      },
      1,
    );
    if (kind === undefined) throw new Error("No kind");
    await license(server, setup.ada, "Ada", kind.id);

    await startedJob(server, setup.ada);
    const refused = await startJob(server, setup.ada).expect(429);

    expect(refused.body).toMatchObject({ reason: "over_limit" });
  });

  it("without AI_REQUIRE_LICENSE, runs steps without a job and starts unlicensed jobs", async () => {
    const setup = await setUp({ env: { AI_REQUIRE_LICENSE: "false" } });
    server = setup.server;

    await organize(server, setup.bob).expect(200);
    const started = await startJob(server, setup.bob).expect(201);
    expect(started.body).toMatchObject({ group_name: null, license_name: null });
    const jobId = AiJobId.type.assert(started.body.job_id);
    // A job that ran under no license is not refused for lacking one
    await organize(server, setup.bob, jobId).expect(200);
    expect(await aiJobSteps(server.adminDb, jobId)).toHaveLength(1);
  });
});

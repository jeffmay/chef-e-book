import {
  aiJobSteps,
  createAiJob,
  createAiWorker,
  enqueueAiRequest,
  getAiJob,
  getAiRequest,
  getAiWorker,
} from "@recipe-book/admin";
import { createWorker, createWorkerServerApi } from "@recipe-book/ai-worker";
import { fakeRunner, organizeEveryItem } from "@recipe-book/ai/testing";
import { BookUserId, fixedId } from "@recipe-book/shared";
import { describe, expect, it } from "vitest";
import { createAdminTestServer } from "../../testing/testServer.ts";

describe("an AI worker against the server", () => {
  it("claims a queued request, runs it and has its answer and trace stored", async () => {
    const server = await createAdminTestServer({ AI_REQUIRE_LICENSE: "false" });
    const made = await createAiWorker(
      server.adminDb,
      { name: "attic", models: ["fake"], max_concurrency: 1 },
      server.clock.now,
    );
    if (made === undefined) throw new Error("No worker");
    const jobId = await createAiJob(
      server.adminDb,
      {
        kind: "organize_ingredients",
        book_user_id: fixedId(BookUserId, "ada"),
        book_id: "book",
        model: "fake",
      },
      server.clock.now,
    );
    const queued = await enqueueAiRequest(
      server.adminDb,
      {
        job_id: jobId,
        kind: "organize_ingredients",
        payload: {
          items: [{ id: "a", name: "Cheddar Cheese", candidates: [{ id: "c", name: "Cheese" }] }],
        },
        model: "fake",
      },
      server.clock.now,
    );
    const { runner } = fakeRunner(organizeEveryItem);
    const worker = createWorker({
      api: createWorkerServerApi({
        url: "http://sync.test",
        secret: made.secret,
        // The worker talks to the server's own app, with no network between them
        fetch: (input, init) => Promise.resolve(server.fetch(new Request(input, init))),
      }),
      runners: new Map([["fake", runner]]),
      maxConcurrency: 1,
      heartbeatMs: 20,
      claimWaitMs: 1000,
    });
    const stop = new AbortController();
    const done = worker.run(stop.signal);

    for (let i = 0; i < 400; i++) {
      if ((await getAiRequest(server.adminDb, queued.id))?.state === "done") break;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    stop.abort();
    await done;

    expect(await getAiRequest(server.adminDb, queued.id)).toMatchObject({
      state: "done",
      claimed_by: made.worker.id,
      answer: {
        suggestions: [{ item_id: "a", decision: "existing", parent_id: "c" }],
        skipped: [],
      },
    });
    expect(await getAiJob(server.adminDb, jobId)).toMatchObject({
      prompt_tokens: 100,
      answer_tokens: 20,
    });
    expect(await aiJobSteps(server.adminDb, jobId)).toMatchObject([
      { model: "fake", prompt_tokens: 100, error_reason: null },
    ]);
    expect(await getAiWorker(server.adminDb, made.worker.id)).toMatchObject({
      status: "up",
      loaded_models: ["fake"],
    });
  });

  it("ends when the secret is not the server's", async () => {
    const server = await createAdminTestServer({ AI_REQUIRE_LICENSE: "false" });
    const { runner } = fakeRunner(organizeEveryItem);
    const worker = createWorker({
      api: createWorkerServerApi({
        url: "http://sync.test",
        secret: "aiw_wrong",
        fetch: (input, init) => Promise.resolve(server.fetch(new Request(input, init))),
      }),
      runners: new Map([["fake", runner]]),
      maxConcurrency: 1,
      heartbeatMs: 20,
      claimWaitMs: 1000,
    });

    await expect(worker.run(new AbortController().signal)).rejects.toMatchObject({
      kind: "unauthorized",
    });
  });
});

import { BookUserId, fixedId } from "@recipe-book/shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  aiJobSteps,
  applyAiJobEvent,
  createAiJob,
  deleteAiJobResults,
  getAiJob,
  sweepAiJobs,
} from "../../jobs/aiJobs.ts";
import { MIGRATED_ADAPTERS, type TestDb } from "../../testing/testDb.ts";
import { AiJobId, AiWorkerId } from "../../types/ids.ts";
import {
  claimAiRequest,
  completeAiRequest,
  enqueueAiRequest,
  failAiRequest,
  getAiRequest,
  MAX_REQUEST_ATTEMPTS,
  QUEUE_TIMEOUT_MS,
  sweepAiQueue,
  takeNudgeTurn,
  WORKER_STALE_MS,
  listAiRequestsOfJob,
  queueDepth,
  releaseAiRequest,
  renewAiRequests,
} from "../aiRequests.ts";
import {
  authenticateAiWorker,
  createAiWorker,
  getAiWorker,
  listAiWorkers,
  liveWorkerModels,
  listNudgeTargets,
  markStaleWorkersDown,
  markWorkerUnreachable,
  pickPreferredWorker,
  recordWorkerHeartbeat,
  rotateAiWorkerSecret,
  setAiWorkerDisabled,
  updateAiWorker,
  WORKER_SECRET_PREFIX,
  DEFAULT_WAKE_TIMEOUT_SECONDS,
  listWakingWorkers,
  recordWorkerAsleep,
  wakeGaveUp,
  hasFreePollingWorker,
} from "../aiWorkers.ts";

const NOW = Date.UTC(2027, 0, 15);
const DAY = 24 * 60 * 60 * 1000;
const FIELDS = { name: "attic", models: ["gemma4", "llama3"], max_concurrency: 2 } as const;

describe.each(MIGRATED_ADAPTERS)("AI workers and the queue ($adapter)", ({ open }) => {
  let test: TestDb;

  beforeEach(async () => {
    test = await open();
  });

  afterEach(() => test.dispose());

  async function newWorker(name = "attic") {
    const made = await createAiWorker(test.db, { ...FIELDS, name }, NOW);
    if (made === undefined) throw new Error("No worker");
    return made;
  }

  async function newJob(at = NOW) {
    return createAiJob(
      test.db,
      {
        kind: "organize_ingredients",
        book_user_id: fixedId(BookUserId, "ada"),
        book_id: "book",
        model: "gemma4",
      },
      at,
    );
  }

  describe("nudged workers", () => {
    const nudge_url = "https://attic.example.ts.net/";

    it("lists those with an address that are enabled and serve the model", async () => {
      const { worker } = await newWorker("attic");
      await newWorker("cellar");
      await updateAiWorker(test.db, worker.id, { ...FIELDS, name: "attic", nudge_url });

      expect(await listNudgeTargets(test.db, "gemma4", NOW)).toEqual([
        {
          id: worker.id,
          name: "attic",
          nudge_url,
          secret_hash: expect.any(String),
          last_heartbeat_at: null,
          status: "down",
          can_wake: false,
          wake_timeout_seconds: DEFAULT_WAKE_TIMEOUT_SECONDS,
          waking_since: null,
          max_concurrency: 2,
          running: 0,
        },
      ]);
      expect(await listNudgeTargets(test.db, "phi", NOW)).toEqual([]);
      await setAiWorkerDisabled(test.db, worker.id, NOW);
      expect(await listNudgeTargets(test.db, "gemma4", NOW)).toEqual([]);
    });

    it("lists them in order, with how much each is running under a live lease", async () => {
      const first = await createAiWorker(
        test.db,
        { ...FIELDS, name: "cellar", priority: 1, nudge_url },
        NOW,
      );
      await createAiWorker(test.db, { ...FIELDS, name: "attic", priority: 2, nudge_url }, NOW);
      if (first === undefined) throw new Error("No worker");
      await enqueueAiRequest(
        test.db,
        { job_id: await newJob(), kind: "organize_ingredients", payload: {}, model: "gemma4" },
        NOW,
      );
      await claimAiRequest(test.db, first.worker, NOW, 1_000);

      const listed = async (at: number) =>
        (await listNudgeTargets(test.db, "gemma4", at)).map((t) => [t.name, t.running]);
      expect(await listed(NOW + 1_000)).toEqual([
        ["cellar", 1],
        ["attic", 0],
      ]);
      // Its lease has run out: it is not known to be busy with it any more
      expect(await listed(NOW + 1_001)).toEqual([
        ["cellar", 0],
        ["attic", 0],
      ]);
    });

    it("knows whether a worker that asks by itself is up with room", async () => {
      const { worker } = await newWorker();
      const free = () => hasFreePollingWorker(test.db, "gemma4", NOW - WORKER_STALE_MS, NOW);
      expect(await free()).toBe(false);
      await recordWorkerHeartbeat(test.db, worker.id, [], NOW);
      expect(await free()).toBe(true);

      for (let i = 0; i < FIELDS.max_concurrency; i++) {
        await enqueueAiRequest(
          test.db,
          { job_id: await newJob(), kind: "organize_ingredients", payload: {}, model: "gemma4" },
          NOW,
        );
        await claimAiRequest(test.db, worker, NOW);
      }
      expect(await free()).toBe(false);
    });

    it("notes an unanswered nudge since the first one, until the worker is heard from", async () => {
      const { worker } = await newWorker();

      await markWorkerUnreachable(test.db, worker.id, NOW, NOW - WORKER_STALE_MS);
      await markWorkerUnreachable(test.db, worker.id, NOW + 5, NOW);
      expect(await getAiWorker(test.db, worker.id)).toMatchObject({ unreachable_since: NOW });

      await recordWorkerHeartbeat(test.db, worker.id, [], NOW + 10);
      expect(await getAiWorker(test.db, worker.id)).toMatchObject({
        status: "up",
        unreachable_since: null,
      });
      // It has just been heard from: one lost nudge says nothing
      await markWorkerUnreachable(test.db, worker.id, NOW + 20, NOW);
      expect(await getAiWorker(test.db, worker.id)).toMatchObject({
        status: "up",
        unreachable_since: null,
      });
    });

    it("gives one caller at a time the turn to nudge for a request", async () => {
      const request = await enqueueAiRequest(
        test.db,
        { job_id: await newJob(), kind: "organize_ingredients", payload: {}, model: "gemma4" },
        NOW,
      );

      expect(await takeNudgeTurn(test.db, request.id, NOW, 10_000)).toBe(true);
      expect(await takeNudgeTurn(test.db, request.id, NOW + 9_999, 10_000)).toBe(false);
      expect(await takeNudgeTurn(test.db, request.id, NOW + 10_000, 10_000)).toBe(true);
      await failAiRequest(test.db, request.id, "unavailable", "gone", NOW);
      expect(await takeNudgeTurn(test.db, request.id, NOW + 60_000, 10_000)).toBe(false);
    });
  });

  describe("waking", () => {
    const sleeper = {
      ...FIELDS,
      nudge_url: "https://relay.example.ts.net/",
      can_wake: true,
      wake_timeout_seconds: 60,
    };

    async function newSleeper() {
      const made = await createAiWorker(test.db, sleeper, NOW);
      if (made === undefined) throw new Error("No worker");
      return made.worker;
    }

    it("marks a sleeping worker down, not unreachable, until it is heard from", async () => {
      const { id } = await newSleeper();
      await recordWorkerHeartbeat(test.db, id, [], NOW);

      await recordWorkerAsleep(test.db, id, false, NOW + 10);
      await recordWorkerAsleep(test.db, id, false, NOW + 20);
      expect(await getAiWorker(test.db, id)).toMatchObject({
        status: "down",
        unreachable_since: null,
        asleep_since: NOW + 10,
        waking_since: null,
      });

      await recordWorkerHeartbeat(test.db, id, [], NOW + 30);
      expect(await getAiWorker(test.db, id)).toMatchObject({ status: "up", asleep_since: null });
    });

    it("keeps when a wake was first sent, and starts over once it has run out", async () => {
      const { id } = await newSleeper();

      await recordWorkerAsleep(test.db, id, true, NOW);
      await recordWorkerAsleep(test.db, id, false, NOW + 1_000);
      await recordWorkerAsleep(test.db, id, true, NOW + 60_000);
      expect(await getAiWorker(test.db, id)).toMatchObject({ waking_since: NOW });
      expect(await listWakingWorkers(test.db, "gemma4", NOW + 60_000)).toEqual(["attic"]);
      expect(await listWakingWorkers(test.db, "gemma4", NOW + 60_001)).toEqual([]);
      expect(await listWakingWorkers(test.db, "phi", NOW)).toEqual([]);

      await recordWorkerAsleep(test.db, id, true, NOW + 60_001);
      expect(await getAiWorker(test.db, id)).toMatchObject({ waking_since: NOW + 60_001 });
    });

    it("gives up on a wake only for work that was waiting while it ran", () => {
      const target = { waking_since: NOW, wake_timeout_seconds: 60 };

      expect(wakeGaveUp(target, NOW, NOW + 60_000)).toBe(false);
      expect(wakeGaveUp(target, NOW, NOW + 60_001)).toBe(true);
      expect(wakeGaveUp(target, NOW + 59_999, NOW + 90_000)).toBe(true);
      expect(wakeGaveUp(target, NOW + 60_000, NOW + 90_000)).toBe(false);
      expect(wakeGaveUp({ ...target, waking_since: null }, NOW, NOW + 90_000)).toBe(false);
    });

    it("forgets a wake when waking is turned off or the address changes", async () => {
      const { id } = await newSleeper();
      await recordWorkerAsleep(test.db, id, true, NOW);

      await updateAiWorker(test.db, id, { ...sleeper, can_wake: false });
      expect(await getAiWorker(test.db, id)).toMatchObject({ waking_since: null });
      await updateAiWorker(test.db, id, { ...sleeper, nudge_url: null });
      expect(await getAiWorker(test.db, id)).toMatchObject({ asleep_since: null });
    });

    it("keeps a request waiting past the queue's time while its worker is waking", async () => {
      const { id } = await createAiWorker(
        test.db,
        { ...sleeper, wake_timeout_seconds: 600 },
        NOW,
      ).then((made) => {
        if (made === undefined) throw new Error("No worker");
        return made.worker;
      });
      const request = await enqueueAiRequest(
        test.db,
        { job_id: await newJob(), kind: "organize_ingredients", payload: {}, model: "gemma4" },
        NOW,
      );
      await recordWorkerAsleep(test.db, id, true, NOW);

      expect(await sweepAiQueue(test.db, NOW + QUEUE_TIMEOUT_MS + 1)).toMatchObject({
        unserved: 0,
      });
      expect(await sweepAiQueue(test.db, NOW + 600_001)).toMatchObject({ unserved: 1 });
      expect(await getAiRequest(test.db, request.id)).toMatchObject({ state: "failed" });
    });
  });

  describe("workers", () => {
    it("makes a worker that is down, with a secret shown once and only its hash kept", async () => {
      const { worker, secret } = await newWorker();

      expect(secret.startsWith(WORKER_SECRET_PREFIX)).toBe(true);
      expect(worker).toEqual({
        id: worker.id,
        name: "attic",
        models: ["gemma4", "llama3"],
        max_concurrency: 2,
        status: "down",
        loaded_models: [],
        last_heartbeat_at: null,
        disabled_at: null,
        nudge_url: null,
        unreachable_since: null,
        can_wake: false,
        wake_timeout_seconds: DEFAULT_WAKE_TIMEOUT_SECONDS,
        waking_since: null,
        asleep_since: null,
        priority: 1,
        created_at: NOW,
        secret_rotated_at: NOW,
      });
      const stored = await test.db.query("SELECT secret_hash FROM ai_workers WHERE id = $1", [
        worker.id,
      ]);
      expect(JSON.stringify(stored.rows)).not.toContain(secret);
    });

    it("refuses a taken name without making a worker", async () => {
      await newWorker();
      expect(await createAiWorker(test.db, FIELDS, NOW + 1)).toBeUndefined();
      expect(await listAiWorkers(test.db)).toHaveLength(1);
    });

    it("lists workers by name and edits them, but not into another's name", async () => {
      const attic = await newWorker("attic");
      const cellar = await newWorker("cellar");

      expect((await listAiWorkers(test.db)).map((worker) => worker.name)).toEqual([
        "attic",
        "cellar",
      ]);
      expect(await updateAiWorker(test.db, attic.worker.id, { ...FIELDS, name: "cellar" })).toBe(
        false,
      );
      expect(
        await updateAiWorker(test.db, cellar.worker.id, {
          name: "cellar",
          models: ["qwen"],
          max_concurrency: 4,
        }),
      ).toBe(true);
      expect(await getAiWorker(test.db, cellar.worker.id)).toMatchObject({
        models: ["qwen"],
        max_concurrency: 4,
      });
    });

    it("knows a worker by its secret, and refuses unknown, malformed and disabled ones", async () => {
      const { worker, secret } = await newWorker();

      expect((await authenticateAiWorker(test.db, secret))?.id).toBe(worker.id);
      expect(await authenticateAiWorker(test.db, `${WORKER_SECRET_PREFIX}nope`)).toBeUndefined();
      expect(await authenticateAiWorker(test.db, "")).toBeUndefined();
      expect(await authenticateAiWorker(test.db, secret.slice(WORKER_SECRET_PREFIX.length))).toBe(
        undefined,
      );

      await setAiWorkerDisabled(test.db, worker.id, NOW + 1);
      expect(await authenticateAiWorker(test.db, secret)).toBeUndefined();
      await setAiWorkerDisabled(test.db, worker.id, null);
      expect((await authenticateAiWorker(test.db, secret))?.id).toBe(worker.id);
    });

    it("stops the old secret working when it is rotated", async () => {
      const { worker, secret } = await newWorker();

      const next = await rotateAiWorkerSecret(test.db, worker.id, NOW + 5);

      if (next === undefined) throw new Error("No secret");
      expect(next).not.toBe(secret);
      expect(await authenticateAiWorker(test.db, secret)).toBeUndefined();
      expect((await authenticateAiWorker(test.db, next))?.secret_rotated_at).toBe(NOW + 5);
      expect(
        await rotateAiWorkerSecret(test.db, fixedId(AiWorkerId, "missing"), NOW),
      ).toBeUndefined();
    });

    it("records heartbeats, marks silent workers down and a disabled one down at once", async () => {
      const attic = await newWorker("attic");
      const cellar = await newWorker("cellar");

      expect(await recordWorkerHeartbeat(test.db, attic.worker.id, ["gemma4"], NOW + 10)).toBe(
        true,
      );
      expect(await recordWorkerHeartbeat(test.db, cellar.worker.id, [], NOW + 20)).toBe(true);
      expect(await getAiWorker(test.db, attic.worker.id)).toMatchObject({
        status: "up",
        loaded_models: ["gemma4"],
        last_heartbeat_at: NOW + 10,
      });

      // Only the one silent since before the line goes down
      expect(await markStaleWorkersDown(test.db, NOW + 15)).toBe(1);
      expect((await getAiWorker(test.db, attic.worker.id))?.status).toBe("down");
      expect((await getAiWorker(test.db, cellar.worker.id))?.status).toBe("up");

      await setAiWorkerDisabled(test.db, cellar.worker.id, NOW + 30);
      expect((await getAiWorker(test.db, cellar.worker.id))?.status).toBe("down");
      expect(await recordWorkerHeartbeat(test.db, cellar.worker.id, [], NOW + 40)).toBe(false);
      expect((await getAiWorker(test.db, cellar.worker.id))?.status).toBe("down");
    });

    it("counts an up worker that never sent a heartbeat as silent", async () => {
      const { worker } = await newWorker();
      await test.db.query("UPDATE ai_workers SET status = 'up' WHERE id = $1", [worker.id]);

      expect(await markStaleWorkersDown(test.db, NOW)).toBe(1);
    });
  });

  describe("requests", () => {
    it("queues a request for a job, preferring a worker", async () => {
      const jobId = await newJob();
      const { worker } = await newWorker();

      const request = await enqueueAiRequest(
        test.db,
        {
          job_id: jobId,
          kind: "organize_ingredients",
          payload: { ingredients: ["flour"] },
          model: "gemma4",
          preferred_worker_id: worker.id,
        },
        NOW + 1,
      );

      expect(request).toEqual({
        id: request.id,
        job_id: jobId,
        kind: "organize_ingredients",
        payload: { ingredients: ["flour"] },
        model: "gemma4",
        preferred_worker_id: worker.id,
        state: "queued",
        claimed_by: null,
        lease_expires_at: null,
        attempts: 0,
        answer: null,
        error_reason: null,
        error_message: null,
        created_at: NOW + 1,
        updated_at: NOW + 1,
        finished_at: null,
      });
      expect(await getAiRequest(test.db, request.id)).toEqual(request);
      expect(await listAiRequestsOfJob(test.db, jobId)).toEqual([request]);
    });

    it("counts what waits and what runs", async () => {
      const jobId = await newJob();
      const queue = (model: string) =>
        enqueueAiRequest(
          test.db,
          { job_id: jobId, kind: "organize_ingredients", payload: {}, model },
          NOW,
        );
      expect(await queueDepth(test.db)).toEqual({ queued: 0, running: 0 });
      const first = await queue("gemma4");
      await queue("gemma4");
      await test.db.query("UPDATE ai_requests SET state = 'running' WHERE id = $1", [first.id]);

      expect(await queueDepth(test.db)).toEqual({ queued: 1, running: 1 });
    });

    it("keeps a request when its preferred worker is removed, and drops it with its job", async () => {
      const jobId = await newJob();
      const { worker } = await newWorker();
      const request = await enqueueAiRequest(
        test.db,
        {
          job_id: jobId,
          kind: "organize_ingredients",
          payload: {},
          model: "gemma4",
          preferred_worker_id: worker.id,
        },
        NOW,
      );

      await test.db.query("DELETE FROM ai_workers WHERE id = $1", [worker.id]);
      expect((await getAiRequest(test.db, request.id))?.preferred_worker_id).toBeNull();

      await test.db.query("DELETE FROM ai_jobs WHERE id = $1", [jobId]);
      expect(await getAiRequest(test.db, request.id)).toBeUndefined();
    });

    it("refuses a request for an unknown job or state", async () => {
      await expect(
        enqueueAiRequest(
          test.db,
          {
            job_id: fixedId(AiJobId, "nojob"),
            kind: "organize_ingredients",
            payload: {},
            model: "gemma4",
          },
          NOW,
        ),
      ).rejects.toThrow();
    });

    it("clears payloads and answers with the job's results, and when the sweep clears old ones", async () => {
      const queue = async (jobId: Awaited<ReturnType<typeof newJob>>) => {
        const request = await enqueueAiRequest(
          test.db,
          {
            job_id: jobId,
            kind: "organize_ingredients",
            payload: { secret: "recipe" },
            model: "m",
          },
          NOW,
        );
        await test.db.query("UPDATE ai_requests SET answer = $2::jsonb WHERE id = $1", [
          request.id,
          JSON.stringify({ parents: [] }),
        ]);
        return request.id;
      };
      const deletedJob = await newJob();
      const deleted = await queue(deletedJob);
      const old = await queue(await newJob(NOW - 40 * DAY));
      const fresh = await queue(await newJob());
      await deleteAiJobResults(test.db, deletedJob, NOW);

      await sweepAiJobs(test.db, NOW, { idleBefore: NOW - DAY, resultsBefore: NOW - 30 * DAY });

      for (const id of [deleted, old]) {
        expect(await getAiRequest(test.db, id)).toMatchObject({ payload: {}, answer: null });
      }
      expect(await getAiRequest(test.db, fresh)).toMatchObject({
        payload: { secret: "recipe" },
        answer: { parents: [] },
      });
    });
  });

  describe("claiming", () => {
    const LEASE = 60_000;

    async function queue(
      jobId: Awaited<ReturnType<typeof newJob>>,
      options: {
        model?: string;
        preferred?: Awaited<ReturnType<typeof newWorker>>["worker"];
        at?: number;
      } = {},
    ) {
      return enqueueAiRequest(
        test.db,
        {
          job_id: jobId,
          kind: "organize_ingredients",
          payload: { items: [] },
          model: options.model ?? "gemma4",
          preferred_worker_id: options.preferred?.id,
        },
        options.at ?? NOW,
      );
    }

    it("hands the oldest queued request to a worker that serves its model, once, with a lease", async () => {
      const { worker } = await newWorker();
      const jobId = await newJob();
      const first = await queue(jobId, { at: NOW });
      const second = await queue(jobId, { at: NOW + 1 });

      const claimed = await claimAiRequest(test.db, worker, NOW + 10, LEASE);

      expect(claimed).toMatchObject({
        id: first.id,
        state: "running",
        claimed_by: worker.id,
        lease_expires_at: NOW + 10 + LEASE,
        attempts: 1,
      });
      expect((await getAiRequest(test.db, second.id))?.state).toBe("queued");
    });

    it("leaves a request that needs a model the worker lacks, or another worker's, or a paused job's", async () => {
      const { worker } = await newWorker("attic");
      const other = (await newWorker("cellar")).worker;
      await recordWorkerHeartbeat(test.db, other.id, [], NOW);
      const jobId = await newJob();
      await queue(jobId, { model: "unknown" });
      await queue(jobId, { preferred: other });
      const pausedJob = await newJob();
      await queue(pausedJob);
      await applyAiJobEvent(test.db, pausedJob, "pause", NOW);

      expect(await claimAiRequest(test.db, worker, NOW + 1)).toBeUndefined();
      // The preferred worker gets its own
      expect((await claimAiRequest(test.db, other, NOW + 1))?.preferred_worker_id).toBe(other.id);
    });

    it("gives a worker no more than it may run at once, and again once one is done", async () => {
      const { worker } = await newWorker();
      const jobId = await newJob();
      await queue(jobId);
      await queue(jobId);
      await queue(jobId);

      const one = await claimAiRequest(test.db, worker, NOW);
      const two = await claimAiRequest(test.db, worker, NOW);
      expect(await claimAiRequest(test.db, worker, NOW)).toBeUndefined();

      if (one === undefined || two === undefined) throw new Error("No claims");
      await completeAiRequest(test.db, one.id, worker.id, { answer: {} }, [], NOW + 1);
      expect((await claimAiRequest(test.db, worker, NOW + 2))?.id).not.toBe(two.id);
    });

    it("gives each request to exactly one of several workers claiming at once", async () => {
      const workers = await Promise.all(
        ["a", "b", "c", "d"].map(async (name) => (await newWorker(name)).worker),
      );
      const jobId = await newJob();
      for (let i = 0; i < 3; i++) await queue(jobId, { at: NOW + i });

      const claims = await Promise.all(
        workers.map((worker) => claimAiRequest(test.db, worker, NOW + 10)),
      );

      const ids = claims.flatMap((claim) => (claim === undefined ? [] : [claim.id]));
      expect(ids).toHaveLength(3);
      expect(new Set(ids).size).toBe(3);
    });

    it("renews the leases of what a worker holds and says to stop what it does not", async () => {
      const { worker } = await newWorker();
      const jobId = await newJob();
      await queue(jobId);
      const held = await claimAiRequest(test.db, worker, NOW, LEASE);
      if (held === undefined) throw new Error("No claim");
      const stranger = await queue(jobId);

      const cancel = await renewAiRequests(
        test.db,
        worker.id,
        [held.id, stranger.id],
        NOW + 30_000,
        LEASE,
      );

      expect(cancel).toEqual([stranger.id]);
      expect((await getAiRequest(test.db, held.id))?.lease_expires_at).toBe(NOW + 30_000 + LEASE);
      expect(await renewAiRequests(test.db, worker.id, [], NOW)).toEqual([]);
    });

    it("puts a paused job's request back in the queue and fails a stopped job's", async () => {
      const { worker } = await newWorker();
      const pausedJob = await newJob();
      const stoppedJob = await newJob();
      await queue(pausedJob, { at: NOW });
      await queue(stoppedJob, { at: NOW + 1 });
      const paused = await claimAiRequest(test.db, worker, NOW + 2);
      const stopped = await claimAiRequest(test.db, worker, NOW + 2);
      if (paused === undefined || stopped === undefined) throw new Error("No claims");
      await applyAiJobEvent(test.db, pausedJob, "pause", NOW + 3);
      await applyAiJobEvent(test.db, stoppedJob, "stop", NOW + 3);

      const cancel = await renewAiRequests(test.db, worker.id, [paused.id, stopped.id], NOW + 4);

      expect(new Set(cancel)).toEqual(new Set([paused.id, stopped.id]));
      expect(await getAiRequest(test.db, paused.id)).toMatchObject({
        state: "queued",
        claimed_by: null,
        lease_expires_at: null,
      });
      expect(await getAiRequest(test.db, stopped.id)).toMatchObject({
        state: "failed",
        error_reason: "stopped",
        finished_at: NOW + 4,
      });
      // Resuming the job lets the paused request be claimed again
      await applyAiJobEvent(test.db, pausedJob, "resume", NOW + 5);
      expect((await claimAiRequest(test.db, worker, NOW + 6))?.id).toBe(paused.id);
    });

    it("takes the first answer, records its steps against the job and settles the tokens", async () => {
      const { worker } = await newWorker();
      const jobId = await newJob();
      await queue(jobId);
      const claimed = await claimAiRequest(test.db, worker, NOW);
      if (claimed === undefined) throw new Error("No claim");
      const step = {
        model: "gemma4",
        system: "S",
        prompt: "P",
        answer: "{}",
        total_ms: 1200.4,
        prompt_tokens: 50,
        answer_tokens: 7,
        started_at: NOW + 1,
        finished_at: NOW + 2,
      };

      expect(
        await completeAiRequest(
          test.db,
          claimed.id,
          worker.id,
          { answer: { parents: [] } },
          [step, step],
          NOW + 3,
        ),
      ).toBe(true);
      expect(
        await completeAiRequest(
          test.db,
          claimed.id,
          worker.id,
          { error_reason: "timeout" },
          [step],
          NOW + 4,
        ),
      ).toBe(false);

      expect(await getAiRequest(test.db, claimed.id)).toMatchObject({
        state: "done",
        answer: { parents: [] },
        lease_expires_at: null,
        finished_at: NOW + 3,
      });
      expect(await getAiJob(test.db, jobId)).toMatchObject({
        prompt_tokens: 100,
        answer_tokens: 14,
      });
      const steps = await aiJobSteps(test.db, jobId);
      expect(steps).toHaveLength(2);
      expect(steps[0]).toMatchObject({ system: "S", prompt: "P", total_ms: 1200, answer: "{}" });
      const linked = await test.db.query(
        "SELECT count(*) AS n FROM ai_job_steps WHERE request_id = $1",
        [claimed.id],
      );
      expect(JSON.stringify(linked.rows)).toContain("2");
    });

    it("fails a request with the reason, and refuses an answer from a worker that does not hold it", async () => {
      const { worker } = await newWorker("attic");
      const other = (await newWorker("cellar")).worker;
      const jobId = await newJob();
      await queue(jobId);
      const claimed = await claimAiRequest(test.db, worker, NOW);
      if (claimed === undefined) throw new Error("No claim");

      expect(await completeAiRequest(test.db, claimed.id, other.id, { answer: {} }, [], NOW)).toBe(
        false,
      );
      expect(
        await completeAiRequest(
          test.db,
          claimed.id,
          worker.id,
          { error_reason: "unavailable" },
          [],
          NOW + 1,
        ),
      ).toBe(true);

      expect(await getAiRequest(test.db, claimed.id)).toMatchObject({
        state: "failed",
        error_reason: "unavailable",
        answer: null,
      });
    });

    it("keeps no text for a job whose results were deleted", async () => {
      const { worker } = await newWorker();
      const jobId = await newJob();
      await queue(jobId);
      const claimed = await claimAiRequest(test.db, worker, NOW);
      if (claimed === undefined) throw new Error("No claim");
      await deleteAiJobResults(test.db, jobId, NOW + 1);

      await completeAiRequest(
        test.db,
        claimed.id,
        worker.id,
        { answer: {} },
        [
          {
            model: "m",
            system: "S",
            prompt: "P",
            answer: "A",
            prompt_tokens: 3,
            answer_tokens: 1,
            started_at: NOW,
            finished_at: NOW + 2,
          },
        ],
        NOW + 2,
      );

      expect((await aiJobSteps(test.db, jobId))[0]).toMatchObject({
        system: null,
        prompt: null,
        answer: null,
        prompt_tokens: 3,
      });
    });

    it("lets a worker give a request back, only if it holds it", async () => {
      const { worker } = await newWorker("attic");
      const other = (await newWorker("cellar")).worker;
      const jobId = await newJob();
      await queue(jobId);
      const claimed = await claimAiRequest(test.db, worker, NOW);
      if (claimed === undefined) throw new Error("No claim");

      expect(await releaseAiRequest(test.db, claimed.id, other.id, NOW + 1)).toBe(false);
      expect(await releaseAiRequest(test.db, claimed.id, worker.id, NOW + 1)).toBe(true);
      expect(await releaseAiRequest(test.db, claimed.id, worker.id, NOW + 2)).toBe(false);

      expect(await getAiRequest(test.db, claimed.id)).toMatchObject({
        state: "queued",
        claimed_by: null,
        attempts: 1,
      });
      expect((await claimAiRequest(test.db, other, NOW + 3))?.attempts).toBe(2);
    });
  });

  describe("stealing and upkeep", () => {
    const LEASE = 60_000;

    async function workerUp(name: string, options: { models?: string[]; loaded?: string[] } = {}) {
      const made = await createAiWorker(
        test.db,
        { name, models: options.models ?? ["gemma4"], max_concurrency: 1 },
        NOW,
      );
      if (made === undefined) throw new Error("No worker");
      await recordWorkerHeartbeat(test.db, made.worker.id, options.loaded ?? [], NOW);
      return made.worker;
    }

    async function queueFor(preferred?: AiWorkerId, at = NOW, model = "gemma4") {
      return enqueueAiRequest(
        test.db,
        {
          job_id: await newJob(),
          kind: "organize_ingredients",
          payload: { items: [] },
          model,
          preferred_worker_id: preferred,
        },
        at,
      );
    }

    it("leaves a request to its preferred worker while that worker is up", async () => {
      const attic = await workerUp("attic");
      const cellar = await workerUp("cellar");
      const request = await queueFor(attic.id);

      expect(await claimAiRequest(test.db, cellar, NOW + 1000)).toBeUndefined();
      expect((await claimAiRequest(test.db, attic, NOW + 1000))?.id).toBe(request.id);
    });

    it.each([
      ["its heartbeat lapses", async (_id: AiWorkerId) => undefined, WORKER_STALE_MS + 1],
      [
        "it is marked down",
        async (id: AiWorkerId) => {
          await test.db.query("UPDATE ai_workers SET status = 'down' WHERE id = $1", [id]);
        },
        1,
      ],
      [
        "it is disabled",
        async (id: AiWorkerId) => {
          await setAiWorkerDisabled(test.db, id, NOW + 1);
        },
        1,
      ],
    ])(
      "lets another worker steal a queued request when the preferred one's %s",
      async (_why, change, later) => {
        const attic = await workerUp("attic");
        const cellar = await workerUp("cellar");
        const request = await queueFor(attic.id);
        await change(attic.id);

        const claimed = await claimAiRequest(test.db, cellar, NOW + later);

        expect(claimed).toMatchObject({ id: request.id, claimed_by: cellar.id });
      },
    );

    it("only steals a request for a model the thief serves", async () => {
      const attic = await workerUp("attic", { models: ["gemma4"] });
      const cellar = await workerUp("cellar", { models: ["llama3"] });
      await queueFor(attic.id);

      expect(await claimAiRequest(test.db, cellar, NOW + WORKER_STALE_MS + 1)).toBeUndefined();
    });

    it("hands a running request whose lease ran out to another worker, and drops the first one's late answer", async () => {
      const attic = await workerUp("attic");
      const cellar = await workerUp("cellar");
      await queueFor();
      const first = await claimAiRequest(test.db, attic, NOW, LEASE);
      if (first === undefined) throw new Error("No claim");

      // Still held: nobody else may have it
      expect(await claimAiRequest(test.db, cellar, NOW + LEASE - 1)).toBeUndefined();
      const stolen = await claimAiRequest(test.db, cellar, NOW + LEASE + 1);

      expect(stolen).toMatchObject({ id: first.id, claimed_by: cellar.id, attempts: 2 });
      expect(
        await completeAiRequest(
          test.db,
          first.id,
          attic.id,
          { answer: { late: true } },
          [],
          NOW + LEASE + 2,
        ),
      ).toBe(false);
      expect(
        await completeAiRequest(
          test.db,
          first.id,
          cellar.id,
          { answer: { ok: true } },
          [],
          NOW + LEASE + 3,
        ),
      ).toBe(true);
      expect(await getAiRequest(test.db, first.id)).toMatchObject({
        state: "done",
        claimed_by: cellar.id,
        answer: { ok: true },
      });
    });

    it("stops handing out a request that has been tried too often", async () => {
      const attic = await workerUp("attic");
      const request = await queueFor();
      let at = NOW;
      for (let i = 0; i < MAX_REQUEST_ATTEMPTS; i++) {
        expect(
          (await claimAiRequest(test.db, { ...attic, max_concurrency: 5 }, at, LEASE))?.id,
        ).toBe(request.id);
        at += LEASE + 1;
      }

      expect(
        await claimAiRequest(test.db, { ...attic, max_concurrency: 5 }, at, LEASE),
      ).toBeUndefined();
      const swept = await sweepAiQueue(test.db, at);
      expect(swept.exhausted).toBe(1);
      expect(await getAiRequest(test.db, request.id)).toMatchObject({
        state: "failed",
        error_reason: "unavailable",
        error_message: expect.stringContaining("stopped answering"),
      });
    });

    it("picks one with room, with the model loaded, then the least busy, and none that is down", async () => {
      const cold = await workerUp("a-cold");
      const warm = await workerUp("b-warm", { loaded: ["gemma4"] });
      const other = await workerUp("c-other", { models: ["llama3"] });
      const pick = (model = "gemma4", at = NOW) =>
        pickPreferredWorker(test.db, model, at - WORKER_STALE_MS);

      expect(await pick()).toBe(warm.id);
      expect(await pick("llama3")).toBe(other.id);
      expect(await pick("mistral")).toBeUndefined();

      // A full worker loses to one with room, even with the model loaded
      await queueFor(warm.id);
      expect(await pick()).toBe(cold.id);
      // With room in both, the loaded model wins over the lighter load
      await test.db.query("UPDATE ai_workers SET max_concurrency = 2 WHERE id = $1", [warm.id]);
      expect(await pick()).toBe(warm.id);
      await test.db.query("UPDATE ai_workers SET loaded_models = '[\"gemma4\"]' WHERE id = $1", [
        cold.id,
      ]);
      expect(await pick()).toBe(cold.id);

      // A silent worker is not picked
      expect(await pick("gemma4", NOW + WORKER_STALE_MS + 1)).toBeUndefined();
    });

    it("picks by the workers' order before anything else", async () => {
      const second = await workerUp("a-second", { loaded: ["gemma4"] });
      const first = await workerUp("b-first");
      await test.db.query("UPDATE ai_workers SET priority = 2 WHERE id = $1", [second.id]);

      expect(await pickPreferredWorker(test.db, "gemma4", NOW - WORKER_STALE_MS)).toBe(first.id);
    });

    it("lists the models workers that are up serve and hold", async () => {
      await workerUp("attic", { models: ["gemma4", "llama3"], loaded: ["gemma4"] });
      const gone = await workerUp("gone", { models: ["mistral"] });
      await setAiWorkerDisabled(test.db, gone.id, NOW);

      expect(await liveWorkerModels(test.db, NOW - WORKER_STALE_MS)).toEqual({
        models: ["gemma4", "llama3"],
        loaded: ["gemma4"],
      });
      expect(await liveWorkerModels(test.db, NOW + 1)).toEqual({ models: [], loaded: [] });
    });

    it("marks silent workers down, and fails what no live worker serves once it has waited long enough", async () => {
      const attic = await workerUp("attic");
      const waiting = await queueFor(undefined, NOW, "mistral");
      const fresh = await queueFor(undefined, NOW + QUEUE_TIMEOUT_MS, "mistral");
      const served = await queueFor(undefined, NOW);

      const at = NOW + QUEUE_TIMEOUT_MS + 1;
      await recordWorkerHeartbeat(test.db, attic.id, [], at);
      const swept = await sweepAiQueue(test.db, at);

      expect(swept).toEqual({ workers_down: 0, exhausted: 0, unserved: 1 });
      expect(await getAiRequest(test.db, waiting.id)).toMatchObject({
        state: "failed",
        error_reason: "unavailable",
        error_message: "No AI worker is available for mistral.",
      });
      expect((await getAiRequest(test.db, fresh.id))?.state).toBe("queued");
      expect((await getAiRequest(test.db, served.id))?.state).toBe("queued");

      const later = await sweepAiQueue(test.db, at + WORKER_STALE_MS + 1);
      expect(later.workers_down).toBe(1);
      expect((await getAiWorker(test.db, attic.id))?.status).toBe("down");
    });

    it("fails a waiting or running request on demand, once", async () => {
      const attic = await workerUp("attic");
      const request = await queueFor();
      await claimAiRequest(test.db, attic, NOW);

      expect(
        await failAiRequest(test.db, request.id, "paused", "An admin paused it.", NOW + 1),
      ).toBe(true);
      expect(await failAiRequest(test.db, request.id, "stopped", "Again.", NOW + 2)).toBe(false);
      expect(await getAiRequest(test.db, request.id)).toMatchObject({
        state: "failed",
        error_reason: "paused",
        error_message: "An admin paused it.",
      });
    });

    it("stores the words of a failure a worker reports", async () => {
      const attic = await workerUp("attic");
      const request = await queueFor();
      await claimAiRequest(test.db, attic, NOW);

      await completeAiRequest(
        test.db,
        request.id,
        attic.id,
        { error_reason: "timeout", error: "Too slow." },
        [],
        NOW + 1,
      );

      expect(await getAiRequest(test.db, request.id)).toMatchObject({
        state: "failed",
        error_reason: "timeout",
        error_message: "Too slow.",
      });
    });

    it("counts a queued request as the job being in use", async () => {
      const jobId = await newJob(NOW);
      await enqueueAiRequest(
        test.db,
        { job_id: jobId, kind: "organize_ingredients", payload: {}, model: "gemma4" },
        NOW + 5000,
      );
      expect((await getAiJob(test.db, jobId))?.updated_at).toBe(NOW + 5000);
    });
  });
});

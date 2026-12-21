import { BookUserId, fixedId } from "@recipe-book/shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createAiJob, deleteAiJobResults, sweepAiJobs } from "../../jobs/aiJobs.ts";
import { MIGRATED_ADAPTERS, type TestDb } from "../../testing/testDb.ts";
import { AiJobId, AiWorkerId } from "../../types/ids.ts";
import { enqueueAiRequest, getAiRequest, listAiRequestsOfJob, queueDepth } from "../aiRequests.ts";
import {
  authenticateAiWorker,
  createAiWorker,
  getAiWorker,
  listAiWorkers,
  markStaleWorkersDown,
  recordWorkerHeartbeat,
  rotateAiWorkerSecret,
  setAiWorkerDisabled,
  updateAiWorker,
  WORKER_SECRET_PREFIX,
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
});

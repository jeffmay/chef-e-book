import { AiFailureReason, AiJobKind, Companion, randomId } from "@recipe-book/shared";
import { type } from "arktype";
import type { ReadonlyDeep } from "type-fest";
import type { Db, Queryable } from "../db/db.ts";
import { recordAiJobStep } from "../jobs/aiJobs.ts";
import { readRow, readRows } from "../db/rows.ts";
import { AiJobId, AiRequestId, AiWorkerId } from "../types/ids.ts";
import { type AiWorker, markStaleWorkersDown } from "./aiWorkers.ts";

/** One model request of a job. `payload` and `answer` are cleared with the job's results. */
export const AiRequest = Companion(
  "AiRequest",
  type({
    id: AiRequestId.type,
    job_id: AiJobId.type,
    kind: AiJobKind.type,
    payload: "object",
    model: "string",
    preferred_worker_id: AiWorkerId.type.or(type.null),
    state: "'queued' | 'running' | 'done' | 'failed'",
    claimed_by: AiWorkerId.type.or(type.null),
    lease_expires_at: "number.epoch | null",
    attempts: "number.integer >= 0",
    answer: type("object").or(type.null),
    error_reason: AiFailureReason.type.or(type.null),
    error_message: type("string").or(type.null),
    created_at: "number.epoch",
    updated_at: "number.epoch",
    finished_at: "number.epoch | null",
  }),
);
export type AiRequest = typeof AiRequest.type.infer;

export type NewAiRequest = {
  job_id: AiJobId;
  kind: AiJobKind;
  payload: object;
  model: string;
  preferred_worker_id?: AiWorkerId | undefined;
};

const COLUMNS = `id, job_id, kind, payload, model, preferred_worker_id, state, claimed_by,
  lease_expires_at, attempts, answer, error_reason, error_message, created_at, updated_at, finished_at`;

/** Puts a request in the queue. */
export async function enqueueAiRequest(
  q: Queryable,
  request: NewAiRequest,
  now: number,
): Promise<AiRequest> {
  const result = await q.query(
    `INSERT INTO ai_requests (id, job_id, kind, payload, model, preferred_worker_id, created_at, updated_at)
     VALUES ($1, $2, $3, $4::jsonb, $5, $6, $7, $7) RETURNING ${COLUMNS}`,
    [
      randomId(AiRequestId),
      request.job_id,
      request.kind,
      JSON.stringify(request.payload),
      request.model,
      request.preferred_worker_id ?? null,
      now,
    ],
  );
  const stored = readRow(AiRequest, result.rows);
  if (stored === undefined) throw new Error("The queue did not return the request it stored");
  // The job is in use, so the hourly sweep does not finish it as idle
  await q.query("UPDATE ai_jobs SET updated_at = $2 WHERE id = $1", [request.job_id, now]);
  return stored;
}

export async function getAiRequest(q: Queryable, id: AiRequestId): Promise<AiRequest | undefined> {
  const result = await q.query(`SELECT ${COLUMNS} FROM ai_requests WHERE id = $1`, [id]);
  return readRow(AiRequest, result.rows);
}

/**
 * Takes the turn to nudge workers for a waiting or running request: true when nobody has for
 * `intervalMs`, and then the time is noted, so of any number of instances one nudges.
 */
export async function takeNudgeTurn(
  q: Queryable,
  id: AiRequestId,
  now: number,
  intervalMs: number,
): Promise<boolean> {
  const result = await q.query(
    `UPDATE ai_requests SET nudged_at = $2
     WHERE id = $1 AND state IN ('queued', 'running') AND (nudged_at IS NULL OR nudged_at <= $3)`,
    [id, now, now - intervalMs],
  );
  return result.affected === 1;
}

/** A job's requests, oldest first. */
export async function listAiRequestsOfJob(q: Queryable, jobId: AiJobId): Promise<AiRequest[]> {
  const result = await q.query(
    `SELECT ${COLUMNS} FROM ai_requests WHERE job_id = $1 ORDER BY created_at, id`,
    [jobId],
  );
  return readRows(AiRequest, result.rows);
}

/** How many requests wait for a worker, and how many a worker is running now. */
export async function queueDepth(q: Queryable): Promise<{ queued: number; running: number }> {
  const result = await q.query(
    `SELECT count(*) FILTER (WHERE state = 'queued') AS queued,
            count(*) FILTER (WHERE state = 'running') AS running
     FROM ai_requests`,
  );
  const depth = readRow(
    Companion(
      "QueueDepth",
      type({ queued: "number.integer >= 0", running: "number.integer >= 0" }),
    ),
    result.rows,
  );
  return depth ?? { queued: 0, running: 0 };
}

/** How long a claim holds a request without a heartbeat to renew it. */
export const DEFAULT_LEASE_MS = 60_000;

/** A worker whose last heartbeat is older than this is failing its heartbeat checks: its work may be stolen. */
export const WORKER_STALE_MS = 30_000;

/** How many times a request is handed out before it fails as `unavailable` (workers keep dying on it). */
export const MAX_REQUEST_ATTEMPTS = 3;

/** How long a request waits when no worker is up for its model, before it fails as `unavailable`. */
export const QUEUE_TIMEOUT_MS = 2 * 60_000;

const WORKER_LOCK_SQL = "SELECT pg_advisory_xact_lock(hashtext($1))";

/**
 * Hands `worker` the oldest request it can run, or `undefined` when there is none or the worker is
 * already running as many as it may. It can run a request when it serves the model, the job is
 * running, and either the request is queued and nothing is preferred, it is the preferred worker,
 * or it is **stealing**: the preferred worker is down, disabled or has not sent a heartbeat since
 * `now - staleMs`; or the request is running but its lease has run out (its worker went silent), and
 * it has been handed out fewer than `MAX_REQUEST_ATTEMPTS` times. Steps are pure, so running one
 * again is safe, and the first answer wins. One `UPDATE … FOR UPDATE SKIP LOCKED`, so two workers
 * (on any instance) never get the same request, and a lock on the worker keeps one worker's claims
 * from racing past its concurrency.
 */
export async function claimAiRequest(
  db: Db,
  worker: ReadonlyDeep<Pick<AiWorker, "id" | "models" | "max_concurrency">>,
  now: number,
  leaseMs: number = DEFAULT_LEASE_MS,
  staleMs: number = WORKER_STALE_MS,
): Promise<AiRequest | undefined> {
  return db.transaction(async (tx) => {
    await tx.query(WORKER_LOCK_SQL, [worker.id]);
    const held = await tx.query(
      "SELECT count(*) AS held FROM ai_requests WHERE claimed_by = $1 AND state = 'running'",
      [worker.id],
    );
    const count = readRow(Companion("Held", type({ held: "number.integer >= 0" })), held.rows);
    if ((count?.held ?? 0) >= worker.max_concurrency) return undefined;
    const claimed = await tx.query(
      `UPDATE ai_requests SET state = 'running', claimed_by = $1, lease_expires_at = $2,
         attempts = attempts + 1, updated_at = $3
       WHERE id = (
         SELECT r.id FROM ai_requests r JOIN ai_jobs j ON j.id = r.job_id
         WHERE j.state = 'running' AND r.model = ANY($4::text[])
           AND ((r.state = 'queued' AND (
                   r.preferred_worker_id IS NULL OR r.preferred_worker_id = $1
                   OR NOT EXISTS (
                     SELECT 1 FROM ai_workers p
                     WHERE p.id = r.preferred_worker_id AND p.status = 'up'
                       AND p.disabled_at IS NULL AND p.last_heartbeat_at >= $5)))
                OR (r.state = 'running' AND r.lease_expires_at < $3 AND r.attempts < $6))
         ORDER BY r.created_at, r.id LIMIT 1 FOR UPDATE OF r SKIP LOCKED)
       RETURNING ${COLUMNS}`,
      [worker.id, now + leaseMs, now, [...worker.models], now - staleMs, MAX_REQUEST_ATTEMPTS],
    );
    return readRow(AiRequest, claimed.rows);
  });
}

/**
 * A worker's heartbeat for the requests it says it is running. Renews the lease of those it holds
 * and tells which to stop: those it does not hold (taken over, or finished), and those whose job is
 * no longer running. A paused job's request goes back in the queue, and a stopped (or finished) job's
 * fails as `stopped`, so neither waits for a lease to run out.
 */
export async function renewAiRequests(
  db: Db,
  workerId: AiWorkerId,
  running: readonly AiRequestId[],
  now: number,
  leaseMs: number = DEFAULT_LEASE_MS,
): Promise<AiRequestId[]> {
  if (running.length === 0) return [];
  return db.transaction(async (tx) => {
    const result = await tx.query(
      `SELECT r.id, j.state AS job_state FROM ai_requests r JOIN ai_jobs j ON j.id = r.job_id
       WHERE r.id = ANY($1::text[]) AND r.claimed_by = $2 AND r.state = 'running'`,
      [[...running], workerId],
    );
    const held = readRows(
      Companion("HeldRequest", type({ id: AiRequestId.type, job_state: "string" })),
      result.rows,
    );
    const cancel = new Set<AiRequestId>(running);
    const keep: AiRequestId[] = [];
    const requeue: AiRequestId[] = [];
    const stop: AiRequestId[] = [];
    for (const { id, job_state } of held) {
      if (job_state === "running") {
        keep.push(id);
        cancel.delete(id);
      } else if (job_state === "paused") requeue.push(id);
      else stop.push(id);
    }
    if (keep.length > 0) {
      await tx.query(
        "UPDATE ai_requests SET lease_expires_at = $2, updated_at = $3 WHERE id = ANY($1::text[])",
        [keep, now + leaseMs, now],
      );
    }
    if (requeue.length > 0) {
      await tx.query(
        `UPDATE ai_requests SET state = 'queued', claimed_by = NULL, lease_expires_at = NULL,
           updated_at = $2 WHERE id = ANY($1::text[])`,
        [requeue, now],
      );
    }
    if (stop.length > 0) {
      await tx.query(
        `UPDATE ai_requests SET state = 'failed', error_reason = 'stopped', lease_expires_at = NULL,
           updated_at = $2, finished_at = $2 WHERE id = ANY($1::text[])`,
        [stop, now],
      );
    }
    return [...cancel];
  });
}

/** What a worker made of a request. */
export type AiRequestOutcome =
  | { answer: object; error_reason?: undefined; error?: undefined }
  | { answer?: undefined; error_reason: AiFailureReason; error?: string | undefined };

/** One prompt a worker ran, as recorded in the job's steps. */
export type WorkerStepRecord = {
  model: string;
  system: string;
  prompt: string;
  answer?: string | undefined;
  error_reason?: string | undefined;
  total_ms?: number | undefined;
  load_ms?: number | undefined;
  prompt_tokens: number;
  answer_tokens: number;
  started_at: number;
  finished_at: number;
};

/**
 * Takes a worker's answer, only if the worker still holds the request: the first answer to arrive
 * wins, and a late one (from a worker whose request was taken over) is dropped, steps and all.
 * Records the steps against the job and adds their tokens to its totals, which is when the
 * license's token count is settled. A job whose results were deleted keeps no text.
 */
export async function completeAiRequest(
  db: Db,
  requestId: AiRequestId,
  workerId: AiWorkerId,
  outcome: ReadonlyDeep<AiRequestOutcome>,
  steps: ReadonlyDeep<WorkerStepRecord[]>,
  now: number,
): Promise<boolean> {
  return db.transaction(async (tx) => {
    const result = await tx.query(
      `UPDATE ai_requests SET state = $3, answer = $4::jsonb, error_reason = $5, error_message = $7,
         lease_expires_at = NULL, updated_at = $6, finished_at = $6
       WHERE id = $1 AND claimed_by = $2 AND state = 'running' RETURNING job_id`,
      [
        requestId,
        workerId,
        outcome.answer === undefined ? "failed" : "done",
        outcome.answer === undefined ? null : JSON.stringify(outcome.answer),
        outcome.error_reason ?? null,
        now,
        outcome.error ?? null,
      ],
    );
    const row = readRow(Companion("Completed", type({ job_id: AiJobId.type })), result.rows);
    if (row === undefined) return false;
    for (const step of steps) {
      await recordAiJobStep(tx, row.job_id, requestId, step);
    }
    await tx.query("UPDATE ai_jobs SET updated_at = $2 WHERE id = $1", [row.job_id, now]);
    return true;
  });
}

/** Puts a request the worker holds back in the queue, for another (or the same) worker. */
export async function releaseAiRequest(
  q: Queryable,
  requestId: AiRequestId,
  workerId: AiWorkerId,
  now: number,
): Promise<boolean> {
  const result = await q.query(
    `UPDATE ai_requests SET state = 'queued', claimed_by = NULL, lease_expires_at = NULL, updated_at = $3
     WHERE id = $1 AND claimed_by = $2 AND state = 'running'`,
    [requestId, workerId, now],
  );
  return result.affected === 1;
}

/** Ends a request that is waiting or running with `reason`, unless it already ended. */
export async function failAiRequest(
  q: Queryable,
  requestId: AiRequestId,
  reason: AiFailureReason,
  message: string,
  now: number,
): Promise<boolean> {
  const result = await q.query(
    `UPDATE ai_requests SET state = 'failed', error_reason = $2, error_message = $3,
       lease_expires_at = NULL, updated_at = $4, finished_at = $4
     WHERE id = $1 AND state IN ('queued', 'running')`,
    [requestId, reason, message, now],
  );
  return result.affected === 1;
}

/** What `sweepAiQueue` did. */
export type AiQueueSweep = { workers_down: number; exhausted: number; unserved: number };

/**
 * The queue's upkeep, run often (every minute or so, by a scheduled function or a timer). Nothing
 * here is needed for a request to be stolen (a claim looks at heartbeats and leases itself); this
 * is what makes a silent worker show as `down`, and what ends requests nothing will ever run:
 * - workers with no heartbeat since `now - staleMs` are marked down;
 * - a running request whose lease ran out after `MAX_REQUEST_ATTEMPTS` hand-outs fails as `unavailable`;
 * - a queued request that waited `queueTimeoutMs` while no worker that is up, or still waking,
 *   serves its model fails as `unavailable`, so the app is told rather than left waiting.
 * Safe to run on any number of instances at once.
 */
export async function sweepAiQueue(
  db: Db,
  now: number,
  options: { staleMs?: number; queueTimeoutMs?: number } = {},
): Promise<AiQueueSweep> {
  const staleMs = options.staleMs ?? WORKER_STALE_MS;
  const queueTimeoutMs = options.queueTimeoutMs ?? QUEUE_TIMEOUT_MS;
  const workers_down = await markStaleWorkersDown(db, now - staleMs);
  const exhausted = (
    await db.query(
      `UPDATE ai_requests SET state = 'failed', error_reason = 'unavailable',
         error_message = 'Every AI worker that took this request stopped answering.',
         lease_expires_at = NULL, updated_at = $1, finished_at = $1
       WHERE state = 'running' AND lease_expires_at < $1 AND attempts >= $2`,
      [now, MAX_REQUEST_ATTEMPTS],
    )
  ).affected;
  const unserved = (
    await db.query(
      `UPDATE ai_requests r SET state = 'failed', error_reason = 'unavailable',
         error_message = 'No AI worker is available for ' || r.model || '.',
         updated_at = $1, finished_at = $1
       WHERE r.state = 'queued' AND r.created_at < $2
         AND NOT EXISTS (
           SELECT 1 FROM ai_workers w
           WHERE w.disabled_at IS NULL AND w.models @> jsonb_build_array(r.model)
             AND (w.status = 'up'
               OR (w.can_wake AND w.waking_since + w.wake_timeout_seconds * 1000 >= $1)))`,
      [now, now - queueTimeoutMs],
    )
  ).affected;
  return { workers_down, exhausted, unserved };
}

import { AiFailureReason, AiJobKind, Companion, randomId } from "@recipe-book/shared";
import { type } from "arktype";
import type { JsonObject } from "type-fest";
import type { Queryable } from "../db/db.ts";
import { readRow, readRows } from "../db/rows.ts";
import { AiJobId, AiRequestId, AiWorkerId } from "../types/ids.ts";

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
    created_at: "number.epoch",
    updated_at: "number.epoch",
    finished_at: "number.epoch | null",
  }),
);
export type AiRequest = typeof AiRequest.type.infer;

export type NewAiRequest = {
  job_id: AiJobId;
  kind: AiJobKind;
  payload: JsonObject;
  model: string;
  preferred_worker_id?: AiWorkerId | undefined;
};

const COLUMNS = `id, job_id, kind, payload, model, preferred_worker_id, state, claimed_by,
  lease_expires_at, attempts, answer, error_reason, created_at, updated_at, finished_at`;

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
  return stored;
}

export async function getAiRequest(q: Queryable, id: AiRequestId): Promise<AiRequest | undefined> {
  const result = await q.query(`SELECT ${COLUMNS} FROM ai_requests WHERE id = $1`, [id]);
  return readRow(AiRequest, result.rows);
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

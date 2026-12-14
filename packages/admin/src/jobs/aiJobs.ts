import { AiJobKind, AiJobState, BookUserId, Companion, randomId } from "@recipe-book/shared";
import { type } from "arktype";
import type { Queryable } from "../db/db.ts";
import { readRow, readRows } from "../db/rows.ts";
import { AiJobId, AiJobStepId, GroupId, GroupLicenseId, ServerUserId } from "../types/ids.ts";

/** A job, with the names the console shows beside it. */
export const AiJob = Companion(
  "AiJob",
  type({
    id: AiJobId.type,
    kind: AiJobKind.type,
    book_user_id: BookUserId.type,
    book_username: "string | null",
    server_user_id: ServerUserId.type.or(type.null),
    server_username: "string | null",
    group_id: GroupId.type.or(type.null),
    group_name: "string | null",
    license_id: GroupLicenseId.type.or(type.null),
    book_id: "string",
    book_name: "string | null",
    model: "string",
    state: AiJobState.type,
    created_at: "number.epoch",
    updated_at: "number.epoch",
    prompt_tokens: "number.integer >= 0",
    answer_tokens: "number.integer >= 0",
    results_deleted_at: "number.epoch | null",
    step_count: "number.integer >= 0",
  }),
);
export type AiJob = typeof AiJob.type.infer;

const SELECT_JOBS = `SELECT j.id, j.kind, j.book_user_id, b.username AS book_username, j.server_user_id,
    s.username AS server_username, j.group_id, g.name AS group_name, j.license_id, j.book_id,
    j.book_name, j.model, j.state, j.created_at, j.updated_at, j.prompt_tokens, j.answer_tokens,
    j.results_deleted_at, (SELECT count(*) FROM ai_job_steps st WHERE st.job_id = j.id) AS step_count
  FROM ai_jobs j
  LEFT JOIN book_users b ON b.id = j.book_user_id
  LEFT JOIN server_users s ON s.id = j.server_user_id
  LEFT JOIN groups g ON g.id = j.group_id`;

/** One model prompt. Its text is `null` once the job's results are deleted. */
export const AiJobStep = Companion(
  "AiJobStep",
  type({
    id: AiJobStepId.type,
    job_id: AiJobId.type,
    model: "string",
    system: "string | null",
    prompt: "string | null",
    answer: "string | null",
    error_reason: "string | null",
    total_ms: "number.integer | null",
    load_ms: "number.integer | null",
    prompt_tokens: "number.integer >= 0",
    answer_tokens: "number.integer >= 0",
    started_at: "number.epoch",
    finished_at: "number.epoch | null",
  }),
);
export type AiJobStep = typeof AiJobStep.type.infer;

export type NewAiJob = {
  kind: AiJobKind;
  book_user_id: BookUserId;
  server_user_id?: ServerUserId | undefined;
  group_id?: GroupId | undefined;
  license_id?: GroupLicenseId | undefined;
  book_id: string;
  book_name?: string | undefined;
  model: string;
};

export async function createAiJob(q: Queryable, job: NewAiJob, now: number): Promise<AiJobId> {
  const id = randomId(AiJobId);
  await q.query(
    `INSERT INTO ai_jobs (id, kind, book_user_id, server_user_id, group_id, license_id, book_id,
       book_name, model, state, created_at, updated_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'running', $10, $10)`,
    [
      id,
      job.kind,
      job.book_user_id,
      job.server_user_id ?? null,
      job.group_id ?? null,
      job.license_id ?? null,
      job.book_id,
      job.book_name ?? null,
      job.model,
      now,
    ],
  );
  return id;
}

export async function getAiJob(q: Queryable, id: AiJobId): Promise<AiJob | undefined> {
  const result = await q.query(`${SELECT_JOBS} WHERE j.id = $1`, [id]);
  return readRow(AiJob, result.rows);
}

export type AiJobFilter = {
  state?: AiJobState | undefined;
  kind?: AiJobKind | undefined;
  group_id?: GroupId | undefined;
  server_user_id?: ServerUserId | undefined;
  book_user_id?: BookUserId | undefined;
  limit?: number | undefined;
};

/** Jobs, newest first. */
export async function listAiJobs(q: Queryable, filter: AiJobFilter = {}): Promise<AiJob[]> {
  const where: string[] = [];
  const params: (string | number)[] = [];
  for (const [column, value] of [
    ["j.state", filter.state],
    ["j.kind", filter.kind],
    ["j.group_id", filter.group_id],
    ["j.server_user_id", filter.server_user_id],
    ["j.book_user_id", filter.book_user_id],
  ] as const) {
    if (value === undefined) continue;
    params.push(value);
    where.push(`${column} = $${params.length}`);
  }
  params.push(filter.limit ?? 200);
  const result = await q.query(
    `${SELECT_JOBS} ${where.length === 0 ? "" : `WHERE ${where.join(" AND ")}`}
     ORDER BY j.created_at DESC, j.id LIMIT $${params.length}`,
    params,
  );
  return readRows(AiJob, result.rows);
}

/** The states a job may move to from each state. `stopped`, `done` and `failed` are final. */
const NEXT_STATES: Record<AiJobState, readonly AiJobState[]> = {
  running: ["paused", "stopped", "done", "failed"],
  paused: ["running", "stopped", "done", "failed"],
  stopped: [],
  done: [],
  failed: [],
};

/** Moves a job to `state`. False when there is no such job or it cannot move there. */
export async function setAiJobState(
  q: Queryable,
  id: AiJobId,
  state: AiJobState,
  now: number,
): Promise<boolean> {
  const from = Object.entries(NEXT_STATES)
    .filter(([, next]) => next.includes(state))
    .map(([name]) => name);
  if (from.length === 0) return false;
  const result = await q.query(
    "UPDATE ai_jobs SET state = $2, updated_at = $3 WHERE id = $1 AND state = ANY($4::text[])",
    [id, state, now, from],
  );
  return result.affected === 1;
}

/** Records that a step has started. */
export async function startAiJobStep(
  q: Queryable,
  step: { job_id: AiJobId; model: string; system: string; prompt: string },
  now: number,
): Promise<AiJobStepId> {
  const id = randomId(AiJobStepId);
  await q.query(
    `INSERT INTO ai_job_steps (id, job_id, model, system, prompt, started_at)
     VALUES ($1, $2, $3, $4, $5, $6)`,
    [id, step.job_id, step.model, step.system, step.prompt, now],
  );
  await q.query("UPDATE ai_jobs SET updated_at = $2 WHERE id = $1", [step.job_id, now]);
  return id;
}

/** What a step used and answered, as the model reported it. */
export type AiStepOutcome = {
  answer?: string | undefined;
  error_reason?: string | undefined;
  total_ms?: number | undefined;
  load_ms?: number | undefined;
  prompt_tokens: number;
  answer_tokens: number;
};

/** Records how a step ended, and adds its tokens to the job's. */
export async function finishAiJobStep(
  q: Queryable,
  jobId: AiJobId,
  stepId: AiJobStepId,
  outcome: AiStepOutcome,
  now: number,
): Promise<void> {
  await q.query(
    `UPDATE ai_job_steps SET answer = $2, error_reason = $3, total_ms = $4, load_ms = $5,
       prompt_tokens = $6, answer_tokens = $7, finished_at = $8
     WHERE id = $1`,
    [
      stepId,
      outcome.answer ?? null,
      outcome.error_reason ?? null,
      outcome.total_ms === undefined ? null : Math.round(outcome.total_ms),
      outcome.load_ms === undefined ? null : Math.round(outcome.load_ms),
      outcome.prompt_tokens,
      outcome.answer_tokens,
      now,
    ],
  );
  // A job whose results were deleted keeps no new text either
  await q.query(
    `UPDATE ai_job_steps SET system = NULL, prompt = NULL, answer = NULL
     WHERE id = $1 AND (SELECT results_deleted_at FROM ai_jobs WHERE id = $2) IS NOT NULL`,
    [stepId, jobId],
  );
  await q.query(
    `UPDATE ai_jobs SET prompt_tokens = prompt_tokens + $2, answer_tokens = answer_tokens + $3,
       updated_at = $4 WHERE id = $1`,
    [jobId, outcome.prompt_tokens, outcome.answer_tokens, now],
  );
}

/** A job's steps, oldest first. */
export async function aiJobSteps(q: Queryable, jobId: AiJobId): Promise<AiJobStep[]> {
  const result = await q.query(
    `SELECT id, job_id, model, system, prompt, answer, error_reason, total_ms, load_ms,
       prompt_tokens, answer_tokens, started_at, finished_at
     FROM ai_job_steps WHERE job_id = $1 ORDER BY started_at, id`,
    [jobId],
  );
  return readRows(AiJobStep, result.rows);
}

/** Deletes a job's prompts and answers, keeping what it used. False when there is no such job. */
export async function deleteAiJobResults(
  q: Queryable,
  jobId: AiJobId,
  now: number,
): Promise<boolean> {
  const result = await q.query(
    "UPDATE ai_jobs SET results_deleted_at = coalesce(results_deleted_at, $2) WHERE id = $1",
    [jobId, now],
  );
  await q.query(
    "UPDATE ai_job_steps SET system = NULL, prompt = NULL, answer = NULL WHERE job_id = $1",
    [jobId],
  );
  return result.affected === 1;
}

const Usage = Companion(
  "Usage",
  type({
    jobs: "number.integer >= 0",
    tokens: "number.integer >= 0",
    active: "number.integer >= 0",
  }),
);
export type AiUsage = typeof Usage.type.infer;

/** The first moment of `now`'s month, in UTC. */
export function monthStart(now: number): number {
  const date = new Date(now);
  return Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), 1);
}

/**
 * What a group has used this month (jobs started, tokens) and how many of its jobs are active:
 * running or paused, and touched since `activeSince` (an abandoned job stops counting).
 */
export async function groupAiUsage(
  q: Queryable,
  groupId: GroupId,
  now: number,
  activeSince: number,
): Promise<AiUsage> {
  const result = await q.query(
    `SELECT
       count(*) FILTER (WHERE created_at >= $2) AS jobs,
       coalesce(sum(prompt_tokens + answer_tokens) FILTER (WHERE created_at >= $2), 0)::bigint AS tokens,
       count(*) FILTER (WHERE state IN ('running', 'paused') AND updated_at >= $3) AS active
     FROM ai_jobs WHERE group_id = $1`,
    [groupId, monthStart(now), activeSince],
  );
  const usage = readRow(Usage, result.rows);
  return usage ?? { jobs: 0, tokens: 0, active: 0 };
}

/**
 * Housekeeping, run hourly: a running or paused job untouched since `idleBefore` is marked done
 * (the app went away without finishing it), and prompts and answers of jobs made before
 * `resultsBefore` are deleted (what they used is kept). Returns how many of each.
 */
export async function sweepAiJobs(
  q: Queryable,
  now: number,
  options: { idleBefore: number; resultsBefore: number },
): Promise<{ finished: number; cleared: number }> {
  const finished = await q.query(
    "UPDATE ai_jobs SET state = 'done', updated_at = $1 WHERE state IN ('running', 'paused') AND updated_at < $2",
    [now, options.idleBefore],
  );
  const cleared = await q.query(
    "UPDATE ai_jobs SET results_deleted_at = $1 WHERE results_deleted_at IS NULL AND created_at < $2",
    [now, options.resultsBefore],
  );
  await q.query(
    `UPDATE ai_job_steps SET system = NULL, prompt = NULL, answer = NULL
     WHERE job_id IN (SELECT id FROM ai_jobs WHERE results_deleted_at IS NOT NULL)
       AND (system IS NOT NULL OR prompt IS NOT NULL OR answer IS NOT NULL)`,
  );
  return { finished: finished.affected, cleared: cleared.affected };
}

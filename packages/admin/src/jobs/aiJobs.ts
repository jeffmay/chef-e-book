import {
  AiJobKind,
  AiJobState,
  BookUserId,
  Companion,
  EnumCompanion,
  randomId,
} from "@recipe-book/shared";
import { type } from "arktype";
import type { Queryable } from "../db/db.ts";
import { readRow, readRows } from "../db/rows.ts";
import type { AiRequestId } from "../types/ids.ts";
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

/** What can happen to a job: an admin pauses, resumes or stops it; its book user finishes it. */
export const AiJobEvent = EnumCompanion("AiJobEvent", [
  "pause",
  "resume",
  "stop",
  "finish",
  "fail",
]);
export type AiJobEvent = typeof AiJobEvent.type.infer;

/**
 * A job's lifecycle as a state machine: for each event, the states it can happen in and the state
 * it leads to. `stopped`, `done` and `failed` are final, since no event leads out of them. The
 * machine's state is `ai_jobs.state`, which `applyAiJobEvent` moves with one conditional `UPDATE`,
 * so instances that race to change a job agree on what happened.
 */
export const AI_JOB_TRANSITIONS = {
  pause: { from: ["running"], to: "paused" },
  resume: { from: ["paused"], to: "running" },
  stop: { from: ["running", "paused"], to: "stopped" },
  finish: { from: ["running", "paused"], to: "done" },
  fail: { from: ["running", "paused"], to: "failed" },
} as const satisfies Readonly<
  Record<AiJobEvent, { readonly from: readonly AiJobState[]; readonly to: AiJobState }>
>;

/** The state `event` moves a job in `state` to, or `undefined` when it cannot happen there. */
export function nextAiJobState(state: AiJobState, event: AiJobEvent): AiJobState | undefined {
  const { from, to }: { from: readonly AiJobState[]; to: AiJobState } = AI_JOB_TRANSITIONS[event];
  return from.includes(state) ? to : undefined;
}

/** Applies `event` to a job. False when there is no such job or the event cannot happen in its state. */
export async function applyAiJobEvent(
  q: Queryable,
  id: AiJobId,
  event: AiJobEvent,
  now: number,
): Promise<boolean> {
  const { from, to }: { from: readonly AiJobState[]; to: AiJobState } = AI_JOB_TRANSITIONS[event];
  const result = await q.query(
    "UPDATE ai_jobs SET state = $2, updated_at = $3 WHERE id = $1 AND state = ANY($4::text[])",
    [id, to, now, [...from]],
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

/**
 * Records how a step ended, and adds its tokens to the job's, whether it answered or failed: they
 * are what the model reports it used, so a malformed answer counts (the model did the work), while
 * a step that never reached the model, or was stopped or timed out mid-answer, reports none.
 */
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

/**
 * Records a step that has already run (one a worker took), against the job and, when a worker ran
 * it, its request, and adds its tokens to the job's. A job whose results were deleted keeps no text.
 */
export async function recordAiJobStep(
  q: Queryable,
  jobId: AiJobId,
  requestId: AiRequestId | undefined,
  step: {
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
  },
): Promise<void> {
  const id = randomId(AiJobStepId);
  await q.query(
    `INSERT INTO ai_job_steps (id, job_id, request_id, model, system, prompt, answer, error_reason,
       total_ms, load_ms, prompt_tokens, answer_tokens, started_at, finished_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)`,
    [
      id,
      jobId,
      requestId ?? null,
      step.model,
      step.system,
      step.prompt,
      step.answer ?? null,
      step.error_reason ?? null,
      step.total_ms === undefined ? null : Math.round(step.total_ms),
      step.load_ms === undefined ? null : Math.round(step.load_ms),
      step.prompt_tokens,
      step.answer_tokens,
      step.started_at,
      step.finished_at,
    ],
  );
  await q.query(
    `UPDATE ai_job_steps SET system = NULL, prompt = NULL, answer = NULL
     WHERE id = $1 AND (SELECT results_deleted_at FROM ai_jobs WHERE id = $2) IS NOT NULL`,
    [id, jobId],
  );
  await q.query(
    `UPDATE ai_jobs SET prompt_tokens = prompt_tokens + $2, answer_tokens = answer_tokens + $3,
       updated_at = $4 WHERE id = $1`,
    [jobId, step.prompt_tokens, step.answer_tokens, step.finished_at],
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

/** What a queued request carries is the job's prompts and answers too: cleared with them. */
const CLEAR_REQUEST_TEXT =
  "UPDATE ai_requests SET payload = '{}'::jsonb, answer = NULL, error_message = NULL";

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
  await q.query(CLEAR_REQUEST_TEXT + " WHERE job_id = $1", [jobId]);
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
  const { from, to } = AI_JOB_TRANSITIONS.finish;
  const finished = await q.query(
    "UPDATE ai_jobs SET state = $3, updated_at = $1 WHERE state = ANY($4::text[]) AND updated_at < $2",
    [now, options.idleBefore, to, [...from]],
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
  await q.query(
    `${CLEAR_REQUEST_TEXT}
     WHERE job_id IN (SELECT id FROM ai_jobs WHERE results_deleted_at IS NOT NULL)
       AND (payload <> '{}'::jsonb OR answer IS NOT NULL)`,
  );
  return { finished: finished.affected, cleared: cleared.affected };
}

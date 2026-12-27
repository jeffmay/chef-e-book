import { Companion, randomId } from "@recipe-book/shared";
import { type } from "arktype";
import type { Queryable } from "../db/db.ts";
import { readRow, readRows } from "../db/rows.ts";
import { AiWorkerId } from "../types/ids.ts";
import { hashToken, newToken } from "../web/sessions.ts";

/** A worker's secret starts with this, so a leaked one is recognised for what it is. */
export const WORKER_SECRET_PREFIX = "aiw_";

/**
 * A worker that runs AI requests next to a model server. `secret_hash` is never part of it: the
 * secret is shown once, when it is made or rotated.
 */
export const AiWorker = Companion(
  "AiWorker",
  type({
    id: AiWorkerId.type,
    name: "string",
    /** The models it can run. */
    models: "string[]",
    max_concurrency: "number.integer >= 1",
    /** Its place in the order workers are given work: the lowest first. */
    priority: "number.integer >= 1",
    status: "'up' | 'down'",
    /** What its model server last reported holding in memory. */
    loaded_models: "string[]",
    last_heartbeat_at: "number.epoch | null",
    disabled_at: "number.epoch | null",
    /** Where the server nudges it when there is work; `null` for a worker that asks by itself. */
    nudge_url: type("string").or(type.null),
    /** Since when its nudges have gone unanswered. */
    unreachable_since: "number.epoch | null",
    /** Whether the server may ask for its machine to be woken. */
    can_wake: "boolean",
    /** How long a wake may take before the worker is given up on. */
    wake_timeout_seconds: "number.integer >= 1",
    /** When the wake now under way was first sent. */
    waking_since: "number.epoch | null",
    /** Since when its machine has been found asleep. */
    asleep_since: "number.epoch | null",
    created_at: "number.epoch",
    secret_rotated_at: "number.epoch",
  }),
);
export type AiWorker = typeof AiWorker.type.infer;

/** The editable part of a worker. */
export type AiWorkerFields = {
  name: string;
  models: readonly string[];
  max_concurrency: number;
  priority?: number | undefined;
  nudge_url?: string | null | undefined;
  can_wake?: boolean | undefined;
  wake_timeout_seconds?: number | undefined;
};

/** How long a wake may take, unless the worker says otherwise. */
export const DEFAULT_WAKE_TIMEOUT_SECONDS = 90;

const COLUMNS = `id, name, models, max_concurrency, status, loaded_models, last_heartbeat_at,
  disabled_at, nudge_url, unreachable_since, can_wake, wake_timeout_seconds, waking_since,
  asleep_since, priority, created_at, secret_rotated_at`;

function newSecret(): string {
  return WORKER_SECRET_PREFIX + newToken();
}

/**
 * Makes a worker, down until its first heartbeat. Returns it with its secret (only the hash is
 * kept), or `undefined` when the name is taken.
 */
export async function createAiWorker(
  q: Queryable,
  fields: AiWorkerFields,
  now: number,
): Promise<{ worker: AiWorker; secret: string } | undefined> {
  const secret = newSecret();
  const result = await q.query(
    `INSERT INTO ai_workers (id, name, secret_hash, models, max_concurrency, created_at, secret_rotated_at,
       nudge_url, can_wake, wake_timeout_seconds, priority)
     VALUES ($1, $2, $3, $4::jsonb, $5, $6, $6, $7, $8, $9, $10) ON CONFLICT (name) DO NOTHING RETURNING ${COLUMNS}`,
    [
      randomId(AiWorkerId),
      fields.name,
      hashToken(secret),
      JSON.stringify(fields.models),
      fields.max_concurrency,
      now,
      fields.nudge_url ?? null,
      fields.can_wake ?? false,
      fields.wake_timeout_seconds ?? DEFAULT_WAKE_TIMEOUT_SECONDS,
      fields.priority ?? 1,
    ],
  );
  const worker = readRow(AiWorker, result.rows);
  return worker === undefined ? undefined : { worker, secret };
}

export async function getAiWorker(q: Queryable, id: AiWorkerId): Promise<AiWorker | undefined> {
  const result = await q.query(`SELECT ${COLUMNS} FROM ai_workers WHERE id = $1`, [id]);
  return readRow(AiWorker, result.rows);
}

/** Every worker, in the order they are given work. */
export async function listAiWorkers(q: Queryable): Promise<AiWorker[]> {
  const result = await q.query(`SELECT ${COLUMNS} FROM ai_workers ORDER BY priority, name`);
  return readRows(AiWorker, result.rows);
}

/**
 * The worker a secret belongs to, or `undefined` for an unknown secret or a disabled worker (a
 * disabled worker cannot tell itself from one that never existed).
 */
export async function authenticateAiWorker(
  q: Queryable,
  secret: string,
): Promise<AiWorker | undefined> {
  if (!secret.startsWith(WORKER_SECRET_PREFIX)) return undefined;
  const result = await q.query(
    `SELECT ${COLUMNS} FROM ai_workers WHERE secret_hash = $1 AND disabled_at IS NULL`,
    [hashToken(secret)],
  );
  return readRow(AiWorker, result.rows);
}

/**
 * Changes a worker's name, models, concurrency, priority, nudge address and waking. False when there is none
 * or the name is taken. A new address has not been found unreachable, asleep or waking yet.
 */
export async function updateAiWorker(
  q: Queryable,
  id: AiWorkerId,
  fields: AiWorkerFields,
): Promise<boolean> {
  const taken = await q.query("SELECT id FROM ai_workers WHERE name = $1 AND id <> $2", [
    fields.name,
    id,
  ]);
  if (taken.rows.length > 0) return false;
  const result = await q.query(
    `UPDATE ai_workers SET name = $2, models = $3::jsonb, max_concurrency = $4, nudge_url = $5,
       can_wake = $6, wake_timeout_seconds = $7, priority = $8,
       unreachable_since = CASE WHEN nudge_url IS DISTINCT FROM $5 THEN NULL ELSE unreachable_since END,
       asleep_since = CASE WHEN nudge_url IS DISTINCT FROM $5 THEN NULL ELSE asleep_since END,
       waking_since = CASE WHEN nudge_url IS DISTINCT FROM $5 OR NOT $6::boolean THEN NULL
         ELSE waking_since END
     WHERE id = $1`,
    [
      id,
      fields.name,
      JSON.stringify(fields.models),
      fields.max_concurrency,
      fields.nudge_url ?? null,
      fields.can_wake ?? false,
      fields.wake_timeout_seconds ?? DEFAULT_WAKE_TIMEOUT_SECONDS,
      fields.priority ?? 1,
    ],
  );
  return result.affected === 1;
}

/**
 * Makes a new secret, which stops the old one working at once. Returns it, or `undefined` when
 * there is no such worker.
 */
export async function rotateAiWorkerSecret(
  q: Queryable,
  id: AiWorkerId,
  now: number,
): Promise<string | undefined> {
  const secret = newSecret();
  const result = await q.query(
    "UPDATE ai_workers SET secret_hash = $2, secret_rotated_at = $3 WHERE id = $1",
    [id, hashToken(secret), now],
  );
  return result.affected === 1 ? secret : undefined;
}

/**
 * Disables a worker (`disabledAt`) or enables it (`null`). Disabling also marks it down, so what it
 * was running can be taken over without waiting for a heartbeat to lapse.
 */
export async function setAiWorkerDisabled(
  q: Queryable,
  id: AiWorkerId,
  disabledAt: number | null,
): Promise<boolean> {
  const result = await q.query(
    `UPDATE ai_workers SET disabled_at = $2,
       status = CASE WHEN $2::bigint IS NULL THEN status ELSE 'down' END WHERE id = $1`,
    [id, disabledAt],
  );
  return result.affected === 1;
}

/** Records a heartbeat: the worker is up and holds `loadedModels`. False for none or a disabled one. */
export async function recordWorkerHeartbeat(
  q: Queryable,
  id: AiWorkerId,
  loadedModels: readonly string[],
  now: number,
): Promise<boolean> {
  const result = await q.query(
    `UPDATE ai_workers SET status = 'up', loaded_models = $2::jsonb, last_heartbeat_at = $3,
       unreachable_since = NULL, waking_since = NULL, asleep_since = NULL
     WHERE id = $1 AND disabled_at IS NULL`,
    [id, JSON.stringify(loadedModels), now],
  );
  return result.affected === 1;
}

/** A worker the server can nudge, with what signs its nudges. */
export const NudgeTarget = Companion(
  "NudgeTarget",
  type({
    id: AiWorkerId.type,
    name: "string",
    nudge_url: "string",
    /** SHA-256 of the secret, base64url: the key of its nudges. Never leaves the server. */
    secret_hash: "string",
    last_heartbeat_at: "number.epoch | null",
    status: "'up' | 'down'",
    can_wake: "boolean",
    wake_timeout_seconds: "number.integer >= 1",
    waking_since: "number.epoch | null",
    max_concurrency: "number.integer >= 1",
    /** The requests it holds whose leases have not run out. */
    running: "number.integer >= 0",
  }),
);
export type NudgeTarget = typeof NudgeTarget.type.infer;

/** How many requests worker `w` holds under a lease that has not run out at `$2`. */
const RUNNING_SQL = `(SELECT count(*) FROM ai_requests r
  WHERE r.claimed_by = w.id AND r.state = 'running' AND r.lease_expires_at >= $2::bigint)`;

/**
 * The enabled workers with a nudge address that serve `model`, in the order they are given work,
 * with how much each is running at `now`.
 */
export async function listNudgeTargets(
  q: Queryable,
  model: string,
  now: number,
): Promise<NudgeTarget[]> {
  const result = await q.query(
    `SELECT w.id, w.name, w.nudge_url, w.secret_hash, w.last_heartbeat_at, w.status, w.can_wake,
       w.wake_timeout_seconds, w.waking_since, w.max_concurrency, ${RUNNING_SQL} AS running
     FROM ai_workers w
     WHERE w.nudge_url IS NOT NULL AND w.disabled_at IS NULL
       AND w.models @> jsonb_build_array($1::text)
     ORDER BY w.priority, w.name`,
    [model, now],
  );
  return readRows(NudgeTarget, result.rows);
}

/**
 * Notes that a nudge went unanswered and marks the worker down, unless it has sent a heartbeat
 * since `staleBefore` (it is busy, or the nudge alone was lost).
 */
export async function markWorkerUnreachable(
  q: Queryable,
  id: AiWorkerId,
  now: number,
  staleBefore: number,
): Promise<void> {
  await q.query(
    `UPDATE ai_workers SET status = 'down', unreachable_since = COALESCE(unreachable_since, $2),
       asleep_since = NULL
     WHERE id = $1 AND (last_heartbeat_at IS NULL OR last_heartbeat_at < $3)`,
    [id, now, staleBefore],
  );
}

/**
 * Notes that a worker's wake relay says its machine is asleep, and `waking` when the relay has just
 * been asked to wake it. Asleep is down, whatever it last said, but not unreachable. A wake under
 * way keeps the time it was first sent, so polling cannot put off giving up on it.
 */
export async function recordWorkerAsleep(
  q: Queryable,
  id: AiWorkerId,
  waking: boolean,
  now: number,
): Promise<void> {
  await q.query(
    `UPDATE ai_workers SET status = 'down', unreachable_since = NULL,
       asleep_since = COALESCE(asleep_since, $3::bigint),
       waking_since = CASE
         WHEN NOT $2::boolean THEN waking_since
         WHEN waking_since IS NULL OR waking_since + wake_timeout_seconds * 1000 < $3::bigint
           THEN $3::bigint
         ELSE waking_since END
     WHERE id = $1 AND disabled_at IS NULL`,
    [id, waking, now],
  );
}

/**
 * Whether waking `target` has been tried and failed for work that has waited since `since`: the
 * wake under way ran out of time, and it ran out after that work arrived. Work that arrives later
 * gets a new try.
 */
export function wakeGaveUp(
  target: Pick<NudgeTarget, "waking_since" | "wake_timeout_seconds">,
  since: number,
  now: number,
): boolean {
  if (target.waking_since === null) return false;
  const deadline = target.waking_since + target.wake_timeout_seconds * 1000;
  return deadline < now && deadline > since;
}

/**
 * Whether a worker that asks for work by itself (no nudge address) is up with room for more: it
 * takes a queued request with nothing done for it.
 */
export async function hasFreePollingWorker(
  q: Queryable,
  model: string,
  staleBefore: number,
  now: number,
): Promise<boolean> {
  const result = await q.query(
    `SELECT w.id FROM ai_workers w
     WHERE w.nudge_url IS NULL AND w.status = 'up' AND w.disabled_at IS NULL
       AND w.last_heartbeat_at >= $3 AND w.models @> jsonb_build_array($1::text)
       AND ${RUNNING_SQL} < w.max_concurrency
     LIMIT 1`,
    [model, now, staleBefore],
  );
  return result.rows.length > 0;
}

/** The names of the workers being woken now that serve `model`. */
export async function listWakingWorkers(
  q: Queryable,
  model: string,
  now: number,
): Promise<string[]> {
  const result = await q.query(
    `SELECT name FROM ai_workers
     WHERE disabled_at IS NULL AND can_wake AND models @> jsonb_build_array($1::text)
       AND waking_since + wake_timeout_seconds * 1000 >= $2::bigint
     ORDER BY priority, name`,
    [model, now],
  );
  return readRows(Companion("WakingWorker", type({ name: "string" })), result.rows).map(
    (row) => row.name,
  );
}

/** Marks every up worker whose last heartbeat is before `staleBefore` down. Returns how many. */
export async function markStaleWorkersDown(q: Queryable, staleBefore: number): Promise<number> {
  const result = await q.query(
    `UPDATE ai_workers SET status = 'down'
     WHERE status = 'up' AND (last_heartbeat_at IS NULL OR last_heartbeat_at < $1)`,
    [staleBefore],
  );
  return result.affected;
}

/**
 * The worker a new request for `model` should wait for: one that is up, not disabled, serves the
 * model and has sent a heartbeat since `staleBefore`; preferring one with room for it, then the
 * first in order, then one that already has the model in memory (no load time), then the one with
 * the least work per slot. `undefined` when none is available.
 */
export async function pickPreferredWorker(
  q: Queryable,
  model: string,
  staleBefore: number,
): Promise<AiWorkerId | undefined> {
  const result = await q.query(
    `SELECT w.id FROM ai_workers w
     WHERE w.status = 'up' AND w.disabled_at IS NULL AND w.last_heartbeat_at >= $2
       AND w.models @> jsonb_build_array($1::text)
     ORDER BY ((SELECT count(*) FROM ai_requests r
        WHERE r.state IN ('queued', 'running')
          AND (r.claimed_by = w.id OR r.preferred_worker_id = w.id)) < w.max_concurrency) DESC,
       w.priority,
       (w.loaded_models @> jsonb_build_array($1::text)) DESC,
       (SELECT count(*) FROM ai_requests r
        WHERE r.state IN ('queued', 'running')
          AND (r.claimed_by = w.id OR r.preferred_worker_id = w.id))::float
         / w.max_concurrency ASC,
       w.id
     LIMIT 1`,
    [model, staleBefore],
  );
  return readRow(Companion("PickedWorker", type({ id: AiWorkerId.type })), result.rows)?.id;
}

/** The models of the workers that are up now and the models they hold in memory. */
export async function liveWorkerModels(
  q: Queryable,
  staleBefore: number,
): Promise<{ models: string[]; loaded: string[] }> {
  const result = await q.query(
    `SELECT models, loaded_models FROM ai_workers
     WHERE status = 'up' AND disabled_at IS NULL AND last_heartbeat_at >= $1`,
    [staleBefore],
  );
  const rows = readRows(
    Companion("LiveWorker", type({ models: "string[]", loaded_models: "string[]" })),
    result.rows,
  );
  return {
    models: [...new Set(rows.flatMap((row) => row.models))].sort(),
    loaded: [...new Set(rows.flatMap((row) => row.loaded_models))].sort(),
  };
}

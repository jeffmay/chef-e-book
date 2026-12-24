import {
  type AiWorker,
  AiRequestId,
  authenticateAiWorker,
  claimAiRequest,
  completeAiRequest,
  failAiRequest,
  getAiJob,
  stepRefusal,
  DEFAULT_LEASE_MS,
  type Db,
  recordWorkerHeartbeat,
  releaseAiRequest,
  renewAiRequests,
} from "@recipe-book/admin";
import {
  AnswerRequest,
  type AnswerResponse,
  type ClaimedRequest,
  ClaimRequest,
  type HeartbeatResponse,
  HeartbeatRequest,
  type ReleaseResponse,
  WORKER_CLAIM_WAIT_MAX_MS,
} from "@recipe-book/shared";
import { type } from "arktype";
import { Hono, type Context } from "hono";
import { readBody } from "../http/readBody.ts";

export type AiWorkerRoutesOptions = {
  db: Db;
  now: () => number;
  /** Whether a job without a license is refused (`AI_REQUIRE_LICENSE`). */
  requireLicense?: boolean;
  /** How long a claim holds a request without a heartbeat (`DEFAULT_LEASE_MS`). */
  leaseMs?: number;
  /** How often a waiting claim looks for a request (1 s). */
  pollMs?: number;
};

type WorkerEnv = { Variables: { worker: AiWorker } };

const SECRET_HEADER = /^Bearer (aiw_\S+)$/;

/** Waits `ms`, or until `signal` aborts. */
function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    signal.addEventListener(
      "abort",
      () => {
        clearTimeout(timer);
        resolve();
      },
      { once: true },
    );
  });
}

/**
 * What an AI worker calls (`/ai/worker/*`, the protocol is in `shared/src/ai/aiWorker.ts`). A
 * worker is not a user: it presents the secret the admin console made for it, and only the hash of
 * that is stored. An unknown secret, a disabled worker and no header are all 401.
 *
 * - `POST /claim` waits up to `wait_ms` (at most 25 s) for a request the worker can run: 200 with
 *   the request, or 204. The wait ends when the worker goes away.
 * - `POST /heartbeat` marks the worker up, notes the models it holds, renews the leases of the
 *   requests it says it runs, names those it should stop, and says whether the server nudges it.
 * - `POST /requests/:id/answer` and `POST /requests/:id/release`.
 */
export function createAiWorkerRoutes(options: AiWorkerRoutesOptions): Hono<WorkerEnv> {
  const { db, now } = options;
  const leaseMs = options.leaseMs ?? DEFAULT_LEASE_MS;
  const pollMs = options.pollMs ?? 1000;
  const requireLicense = options.requireLicense ?? false;
  const routes = new Hono<WorkerEnv>();

  routes.use(async (c, next) => {
    const secret = SECRET_HEADER.exec(c.req.header("Authorization") ?? "")?.[1];
    const worker = secret === undefined ? undefined : await authenticateAiWorker(db, secret);
    if (worker === undefined) return c.json({ error: "Unknown or disabled AI worker." }, 401);
    c.set("worker", worker);
    return next();
  });

  /** The request's body checked against `companion`, or the response refusing it. */
  async function readChecked<T>(
    c: Context<WorkerEnv>,
    check: (body: unknown) => T | type.errors,
  ): Promise<{ body: T } | { refusal: Response }> {
    const read = await readBody(c);
    if (!read.ok) return { refusal: c.json({ error: read.error }, read.status) };
    const body = check(read.body ?? {});
    if (body instanceof type.errors) return { refusal: c.json({ error: body.summary }, 400) };
    return { body };
  }

  routes.post("/claim", async (c) => {
    const worker = c.get("worker");
    const read = await readChecked(c, (body) => ClaimRequest.type(body));
    if ("refusal" in read) return read.refusal;
    const deadline = now() + Math.min(read.body.wait_ms ?? 0, WORKER_CLAIM_WAIT_MAX_MS);
    const signal = c.req.raw.signal;
    for (;;) {
      const claimed = await claimAiRequest(db, worker, now(), leaseMs);
      if (claimed !== undefined) {
        // The license may have ended or run out of tokens since the request was queued
        const job = await getAiJob(db, claimed.job_id);
        if (job !== undefined && (job.license_id !== null || requireLicense)) {
          const limit = await stepRefusal(db, job, now());
          if (limit !== undefined) {
            await failAiRequest(db, claimed.id, limit.reason, limit.message, now());
            continue;
          }
        }
        const reply: ClaimedRequest = {
          id: claimed.id,
          job_id: claimed.job_id,
          kind: claimed.kind,
          model: claimed.model,
          payload: claimed.payload,
          attempts: claimed.attempts,
        };
        return c.json(reply);
      }
      if (signal.aborted || now() + pollMs > deadline) return c.body(null, 204);
      await sleep(pollMs, signal);
    }
  });

  routes.post("/heartbeat", async (c) => {
    const worker = c.get("worker");
    const read = await readChecked(c, (body) => HeartbeatRequest.type(body));
    if ("refusal" in read) return read.refusal;
    const at = now();
    await recordWorkerHeartbeat(db, worker.id, read.body.loaded_models, at);
    const running = read.body.running.flatMap((id) => {
      const checked = AiRequestId.type(id);
      return checked instanceof type.errors ? [] : [checked];
    });
    const cancel = await renewAiRequests(db, worker.id, running, at, leaseMs);
    // An id that was not even an id is also something this worker does not hold
    const unknown = read.body.running.filter((id) => !running.some((known) => known === id));
    const reply: HeartbeatResponse = {
      cancel: [...cancel, ...unknown],
      nudged: worker.nudge_url !== null,
    };
    return c.json(reply);
  });

  routes.post("/requests/:id/answer", async (c) => {
    const worker = c.get("worker");
    const id = AiRequestId.type(c.req.param("id"));
    if (id instanceof type.errors) return c.json({ error: "There is no such request." }, 404);
    const read = await readChecked(c, (body) => AnswerRequest.type(body));
    if ("refusal" in read) return read.refusal;
    const { answer, error_reason, steps } = read.body;
    const outcome =
      answer !== undefined && error_reason === undefined
        ? { answer }
        : answer === undefined && error_reason !== undefined
          ? { error_reason }
          : undefined;
    if (outcome === undefined) {
      return c.json({ error: "Send either an answer or an error_reason." }, 400);
    }
    const accepted = await completeAiRequest(db, id, worker.id, outcome, steps, now());
    const reply: AnswerResponse = { accepted };
    return c.json(reply);
  });

  routes.post("/requests/:id/release", async (c) => {
    const worker = c.get("worker");
    const id = AiRequestId.type(c.req.param("id"));
    if (id instanceof type.errors) return c.json({ error: "There is no such request." }, 404);
    const released = await releaseAiRequest(db, id, worker.id, now());
    const reply: ReleaseResponse = { released };
    return c.json(reply);
  });

  return routes;
}

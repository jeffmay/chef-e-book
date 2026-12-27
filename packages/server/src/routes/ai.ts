import {
  admitAiJob,
  AiJobId,
  createAiJob,
  type Db,
  type AiJob,
  AiRequestId,
  enqueueAiRequest,
  failAiRequest,
  getAiJob,
  getAiRequest,
  getBookUser,
  GroupId,
  listNudgeTargets,
  liveWorkerModels,
  listWakingWorkers,
  applyAiJobEvent,
  pickPreferredWorker,
  stepRefusal,
  sweepAiQueue,
  takeNudgeTurn,
  WORKER_STALE_MS,
} from "@recipe-book/admin";
import {
  type AiFailureReason,
  type AiRequestStatus,
  type EnqueuedAiRequest,
  FinishAiJobRequest,
  InterpretInstructionsRequest,
  OrganizeIngredientsRequest,
  StartAiJobRequest,
  type StartAiJobResponse,
  type UserId,
} from "@recipe-book/shared";
import { isInvalid, validate } from "@recipe-book/shared/src/yjs/validation.ts";
import { type } from "arktype";
import { Hono, type Context } from "hono";
import type { ReadonlyDeep } from "type-fest";
import { type AiJobRegistry, stateRefusal, tracedRunner } from "../ai/aiJobs.ts";
import { reachWorkers } from "../ai/nudgeWorkers.ts";
import {
  AiRunnerError,
  type AiRunner,
  interpretRecipe,
  organizeIngredients,
} from "@recipe-book/ai";
import { readBody } from "../http/readBody.ts";
import { createAiWorkerRoutes } from "./aiWorker.ts";
import {
  createAuthenticate,
  authOf,
  optionalAuthOf,
  type AuthEnv,
} from "../middleware/requireUser.ts";
import type { RequireUserOptions } from "../middleware/authenticateRequest.ts";

/** The status each failure answers with. */
const FAILURE_STATUS = {
  unavailable: 503,
  timeout: 503,
  invalid_output: 503,
  paused: 409,
  stopped: 409,
  unlicensed: 403,
  over_limit: 429,
} as const satisfies Record<AiFailureReason, number>;

const NEEDS_JOB =
  "Server AI on this server needs a license and a job (POST /ai/jobs). Update the app, then ask for a license.";

/** How often a waiting request's polls nudge the workers again and tidy the queue. */
export const RENUDGE_MS = 10_000;

/**
 * Answers with what `work` returns. The signal aborts when the client goes away before it has been
 * answered, so the model's work can stop.
 */
async function answer(c: Context, work: (signal: AbortSignal) => Promise<object>) {
  const signal = c.req.raw.signal;
  try {
    return c.json(await work(signal));
  } catch (error) {
    if (signal.aborted) return new Response(null, { status: 499 });
    if (!(error instanceof AiRunnerError)) throw error;
    console.warn("AI request failed:", error);
    return c.json({ error: error.message, reason: error.reason }, FAILURE_STATUS[error.reason]);
  }
}

/** A runner for a step to use, or the response that refuses it. */
type StepRunner = { runner: AiRunner } | { refusal: Response };

/** With these, AI requests run as traced, licensed jobs (see `docs/server-admin-plan.md`). */
export type AiJobOptions = {
  db: Db;
  registry: AiJobRegistry;
  auth: ReadonlyDeep<RequireUserOptions>;
  /** Whether a step needs a job under a running license (`AI_REQUIRE_LICENSE`). */
  requireLicense: boolean;
  /**
   * `AI_ENGINE=workers`: the two steps queue the request for an AI worker and answer 202, and
   * `GET /ai/requests/:id` says where it is. Otherwise they run the model and wait for it.
   */
  queued?: boolean;
  now: () => number;
  /** How nudges are sent; the global `fetch` by default. */
  nudgeFetch?: typeof fetch | undefined;
};

/**
 * `GET /ai/status`, and the AI steps `POST /ai/organize-ingredients` and
 * `POST /ai/interpret-instructions`. With `jobs`, `POST /ai/jobs` starts a job for a logged-in book
 * user (under a running license, when one is required), `POST /ai/jobs/:id/finish` ends it, and a
 * step that names a `job_id` is traced and can be paused or stopped. Without a `job_id` a step is
 * refused when a license is required, and runs untraced otherwise.
 */
export function createAiRoutes(runner: AiRunner, jobs?: AiJobOptions): Hono<AuthEnv> {
  const routes = new Hono<AuthEnv>();

  routes.get("/status", async (c) => {
    const status = await runner.status();
    return c.json(
      jobs === undefined
        ? status
        : { ...status, jobs: true, license_required: jobs.requireLicense },
    );
  });

  /**
   * The runner a step uses, or the response refusing it. Without `jobs`: the plain one, open and
   * untraced, as before licenses.
   */
  /** With queued AI, what the two steps do instead of running the model. */
  let queueStep:
    | ((
        c: Context<AuthEnv>,
        kind: AiJob["kind"],
        body: object & { job_id?: string | undefined },
      ) => Promise<Response>)
    | undefined;

  let runnerFor = async (
    _c: Context<AuthEnv>,
    _jobId: string | undefined,
  ): Promise<StepRunner> => ({
    runner,
  });

  if (jobs !== undefined) {
    const options = jobs;
    // Workers pull from the queue with a secret of their own, not a user's session
    routes.route(
      "/worker",
      createAiWorkerRoutes({
        db: options.db,
        now: options.now,
        requireLicense: options.requireLicense,
      }),
    );
    const required = createAuthenticate(options.auth, true);
    const optional = createAuthenticate(options.auth, false);

    routes.post("/jobs", required, async (c) => {
      const read = await readBody(c);
      if (!read.ok) return c.json({ error: read.error }, read.status);
      const body = StartAiJobRequest.type(read.body ?? {});
      if (body instanceof type.errors) return c.json({ error: body.summary }, 400);
      const groupId = body.group_id === undefined ? undefined : GroupId.type(body.group_id);
      if (groupId instanceof type.errors) {
        return c.json({ error: "There is no such group." }, 400);
      }
      const { user_id } = authOf(c);
      const now = options.now();
      // Admitted and created in one transaction, which holds the group's lock until the job is in
      const started = await options.db.transaction(async (tx) => {
        const admission = await admitAiJob(tx, user_id, groupId, now);
        if (!admission.ok && options.requireLicense) return admission;
        const serverUserId = admission.ok
          ? admission.server_user_id
          : ((await getBookUser(tx, user_id))?.server_user_id ?? undefined);
        const jobId = await createAiJob(
          tx,
          {
            kind: body.kind,
            book_user_id: user_id,
            server_user_id: serverUserId,
            group_id: admission.ok ? admission.license.group_id : undefined,
            license_id: admission.ok ? admission.license.id : undefined,
            book_id: body.book_id,
            book_name: body.book_name,
            model: runner.model,
          },
          now,
        );
        const reply: StartAiJobResponse = {
          job_id: jobId,
          group_name: admission.ok ? admission.license.group_name : null,
          license_name: admission.ok ? admission.kind.name : null,
        };
        return { ok: true as const, reply };
      });
      if (!started.ok) {
        return c.json(
          { error: started.message, reason: started.reason },
          FAILURE_STATUS[started.reason],
        );
      }
      return c.json(started.reply, 201);
    });

    /** The caller's job named by `id`, or the 404 to answer with when they have none. */
    async function ownJob(c: Context<AuthEnv>, userId: UserId, id: unknown) {
      const jobId = AiJobId.type(id);
      const job = jobId instanceof type.errors ? undefined : await getAiJob(options.db, jobId);
      if (job === undefined || job.book_user_id !== userId) {
        return { refusal: c.json({ error: "You have no such AI job here." }, 404) };
      }
      return { job };
    }

    routes.post("/jobs/:id/finish", required, async (c) => {
      const read = await readBody(c);
      if (!read.ok) return c.json({ error: read.error }, read.status);
      const body = FinishAiJobRequest.type(read.body ?? {});
      if (body instanceof type.errors) return c.json({ error: body.summary }, 400);
      const owned = await ownJob(c, authOf(c).user_id, c.req.param("id"));
      if ("refusal" in owned) return owned.refusal;
      const { job } = owned;
      await applyAiJobEvent(
        options.db,
        job.id,
        body.failed === true ? "fail" : "finish",
        options.now(),
      );
      return c.json({ state: (await getAiJob(options.db, job.id))?.state ?? job.state });
    });

    routes.use("/organize-ingredients", optional);
    routes.use("/interpret-instructions", optional);
    /** Traced for the step's job; the plain runner for none, unless a license is required. */
    const stepRunner = async (
      c: Context<AuthEnv>,
      jobId: string | undefined,
    ): Promise<StepRunner> => {
      if (jobId === undefined) {
        if (!options.requireLicense) return { runner };
        return { refusal: c.json({ error: NEEDS_JOB, reason: "unlicensed" }, 403) };
      }
      const auth = optionalAuthOf(c);
      if (auth === undefined) {
        return { refusal: c.json({ error: "Log in to this server first." }, 401) };
      }
      const owned = await ownJob(c, auth.user_id, jobId);
      if ("refusal" in owned) return { refusal: owned.refusal };
      return {
        runner: tracedRunner(runner, {
          db: options.db,
          registry: options.registry,
          jobId: owned.job.id,
          requireLicense: options.requireLicense,
          now: options.now,
        }),
      };
    };

    runnerFor = stepRunner;

    const nudging = { db: options.db, now: options.now, fetch: options.nudgeFetch };

    /**
     * With `queued`: checks the job and the license, queues the request, nudges the workers that
     * take nudges, and answers 202. Without a worker up or waking for the model, it fails now (503)
     * rather than wait. Nudged workers are tried in their order (`reachWorkers`).
     */
    async function enqueue(
      c: Context<AuthEnv>,
      kind: AiJob["kind"],
      body: object & { job_id?: string | undefined },
    ): Promise<Response> {
      if (body.job_id === undefined) {
        return options.requireLicense
          ? c.json({ error: NEEDS_JOB, reason: "unlicensed" }, 403)
          : c.json({ error: "Queued AI requests need a job (POST /ai/jobs)." }, 400);
      }
      const auth = optionalAuthOf(c);
      if (auth === undefined) return c.json({ error: "Log in to this server first." }, 401);
      const owned = await ownJob(c, auth.user_id, body.job_id);
      if ("refusal" in owned) return owned.refusal;
      const { job } = owned;
      const now = options.now();
      const refused = stateRefusal(job);
      if (refused !== undefined) {
        return c.json(
          { error: refused.message, reason: refused.reason },
          FAILURE_STATUS[refused.reason],
        );
      }
      if (job.license_id !== null || options.requireLicense) {
        const limit = await stepRefusal(options.db, job, now);
        if (limit !== undefined) {
          return c.json(
            { error: limit.message, reason: limit.reason },
            FAILURE_STATUS[limit.reason],
          );
        }
      }
      const targets = await listNudgeTargets(options.db, job.model, now);
      const preferred =
        targets.length > 0
          ? undefined
          : await pickPreferredWorker(options.db, job.model, now - WORKER_STALE_MS);
      const noWorker = () =>
        c.json(
          { error: `No AI worker is running for ${job.model}.`, reason: "unavailable" },
          FAILURE_STATUS.unavailable,
        );
      if (targets.length === 0 && preferred === undefined) return noWorker();
      const request = await enqueueAiRequest(
        options.db,
        { job_id: job.id, kind, payload: body, model: job.model, preferred_worker_id: preferred },
        now,
      );
      // The first nudge is now (below), so polls leave it a while before the next
      await takeNudgeTurn(options.db, request.id, now, 0);
      if (targets.length > 0) {
        // Queued first: a worker asks for work as soon as it is nudged
        await reachWorkers(targets, { ...nudging, model: job.model, since: now });
        const live = await liveWorkerModels(options.db, options.now() - WORKER_STALE_MS);
        const waking = await listWakingWorkers(options.db, job.model, options.now());
        const waiting = (await getAiRequest(options.db, request.id))?.state === "queued";
        if (waiting && !live.models.includes(job.model) && waking.length === 0) {
          const why = `No AI worker is running for ${job.model}.`;
          await failAiRequest(options.db, request.id, "unavailable", why, options.now());
          return noWorker();
        }
      }
      const reply: EnqueuedAiRequest = { request_id: request.id, state: "queued" };
      return c.json(reply, 202);
    }

    queueStep = options.queued === true ? enqueue : undefined;

    if (options.queued === true) {
      routes.get("/requests/:id", required, async (c) => {
        const id = AiRequestId.type(c.req.param("id"));
        const request = id instanceof type.errors ? undefined : await getAiRequest(options.db, id);
        const owned =
          request === undefined ? undefined : await ownJob(c, authOf(c).user_id, request.job_id);
        if (request === undefined || owned === undefined || "refusal" in owned) {
          return c.json({ error: "You have no such AI request here." }, 404);
        }
        let current = request;
        // A request waiting on a job that an admin has since paused or stopped will not be handed
        // out: end it, so the app is told (and may ask again after a resume)
        if (current.state === "queued") {
          const halted = stateRefusal(owned.job);
          if (halted !== undefined) {
            await failAiRequest(
              options.db,
              current.id,
              halted.reason,
              halted.message,
              options.now(),
            );
            current = (await getAiRequest(options.db, current.id)) ?? current;
          }
        }
        // The app's polls are the queue's clock: there is no timer on a serverless host. While a
        // request is stuck, nudge the workers again, then end what no worker will run
        const stuck =
          current.state === "queued" ||
          (current.state === "running" && (current.lease_expires_at ?? 0) < options.now());
        if (stuck && (await takeNudgeTurn(options.db, current.id, options.now(), RENUDGE_MS))) {
          const targets = await listNudgeTargets(options.db, current.model, options.now());
          await reachWorkers(targets, {
            ...nudging,
            model: current.model,
            since: current.created_at,
          });
          await sweepAiQueue(options.db, options.now());
          current = (await getAiRequest(options.db, current.id)) ?? current;
        }
        const [waking] =
          current.state === "queued"
            ? await listWakingWorkers(options.db, current.model, options.now())
            : [];
        const status: AiRequestStatus = {
          id: current.id,
          state: current.state,
          ...(waking !== undefined && { waking }),
          ...(current.state === "done" && current.answer !== null && { answer: current.answer }),
          ...(current.state === "failed" && {
            reason: current.error_reason ?? "unavailable",
            error: current.error_message ?? "The AI request failed.",
          }),
        };
        return c.json(status);
      });
    }
  }

  routes.post("/organize-ingredients", async (c) => {
    const read = await readBody(c);
    if (!read.ok) return c.json({ error: read.error }, read.status);
    const body = validate(OrganizeIngredientsRequest, read.body);
    if (isInvalid(body)) return c.json({ error: body.errors.summary }, 400);
    if (queueStep !== undefined) return queueStep(c, "organize_ingredients", body);
    const step = await runnerFor(c, body.job_id);
    if ("refusal" in step) return step.refusal;
    return answer(c, (signal) => organizeIngredients(step.runner, body.items, signal));
  });

  routes.post("/interpret-instructions", async (c) => {
    const read = await readBody(c);
    if (!read.ok) return c.json({ error: read.error }, read.status);
    const body = validate(InterpretInstructionsRequest, read.body);
    if (isInvalid(body)) return c.json({ error: body.errors.summary }, 400);
    if (queueStep !== undefined) return queueStep(c, "interpret_instructions", body);
    const step = await runnerFor(c, body.job_id);
    if ("refusal" in step) return step.refusal;
    return answer(c, (signal) => interpretRecipe(step.runner, body, signal));
  });

  return routes;
}

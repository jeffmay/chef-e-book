import {
  admitAiJob,
  AiJobId,
  createAiJob,
  type Db,
  getAiJob,
  getBookUser,
  GroupId,
  applyAiJobEvent,
} from "@recipe-book/admin";
import {
  type AiFailureReason,
  FinishAiJobRequest,
  InterpretInstructionsRequest,
  OrganizeIngredientsRequest,
  StartAiJobRequest,
  type StartAiJobResponse,
  type UserId,
} from "@recipe-book/shared";
import { isInvalid, validate } from "@recipe-book/shared/src/yjs/validation.ts";
import { type } from "arktype";
import { Router, type Request, type Response } from "express";
import type { ReadonlyDeep } from "type-fest";
import { type AiJobRegistry, tracedRunner } from "../ai/aiJobs.ts";
import { AiRunnerError, type AiRunner } from "../ai/aiRunner.ts";
import { interpretInstructions } from "../ai/prompts/interpretInstructions.ts";
import { organizeIngredients } from "../ai/prompts/organizeIngredients.ts";
import {
  authOf,
  createAuthenticate,
  optionalAuthOf,
  type RequireUserOptions,
} from "../middleware/requireUser.ts";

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

/** Aborts when the client goes away before it has been answered, so the model stops working. */
function abortOnDisconnect(res: Response): AbortSignal {
  const controller = new AbortController();
  res.on("close", () => {
    if (!res.writableEnded) controller.abort();
  });
  return controller.signal;
}

async function answer(res: Response, work: (signal: AbortSignal) => Promise<object>) {
  const signal = abortOnDisconnect(res);
  try {
    res.json(await work(signal));
  } catch (error) {
    if (signal.aborted) return;
    if (!(error instanceof AiRunnerError)) throw error;
    console.warn("AI request failed:", error);
    res.status(FAILURE_STATUS[error.reason]).json({ error: error.message, reason: error.reason });
  }
}

/** With these, AI requests run as traced, licensed jobs (see `docs/server-admin-plan.md`). */
export type AiJobOptions = {
  db: Db;
  registry: AiJobRegistry;
  auth: ReadonlyDeep<RequireUserOptions>;
  /** Whether a step needs a job under a running license (`AI_REQUIRE_LICENSE`). */
  requireLicense: boolean;
  now: () => number;
};

/**
 * `GET /ai/status`, and the AI steps `POST /ai/organize-ingredients` and
 * `POST /ai/interpret-instructions`. With `jobs`, `POST /ai/jobs` starts a job for a logged-in book
 * user (under a running license, when one is required), `POST /ai/jobs/:id/finish` ends it, and a
 * step that names a `job_id` is traced and can be paused or stopped. Without a `job_id` a step is
 * refused when a license is required, and runs untraced otherwise.
 */
export function createAiRouter(runner: AiRunner, jobs?: AiJobOptions): Router {
  const router = Router();

  router.get("/status", async (_req: Request, res: Response) => {
    const status = await runner.status();
    res.json(
      jobs === undefined
        ? status
        : { ...status, jobs: true, license_required: jobs.requireLicense },
    );
  });

  /**
   * The runner a step uses, or `undefined` after answering. Without `jobs`: the plain one, open and
   * untraced, as before licenses.
   */
  let runnerFor = async (
    _req: Request,
    _res: Response,
    _jobId: string | undefined,
  ): Promise<AiRunner | undefined> => runner;

  if (jobs !== undefined) {
    const options = jobs;
    const required = createAuthenticate(options.auth, true);
    const optional = createAuthenticate(options.auth, false);

    router.post("/jobs", required, async (req: Request, res: Response) => {
      const body = StartAiJobRequest.type(req.body ?? {});
      if (body instanceof type.errors) {
        res.status(400).json({ error: body.summary });
        return;
      }
      const groupId = body.group_id === undefined ? undefined : GroupId.type(body.group_id);
      if (groupId instanceof type.errors) {
        res.status(400).json({ error: "There is no such group." });
        return;
      }
      const { user_id } = authOf(req);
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
        res
          .status(FAILURE_STATUS[started.reason])
          .json({ error: started.message, reason: started.reason });
        return;
      }
      const { reply } = started;
      res.status(201).json(reply);
    });

    /** The caller's job named by `id`, or `undefined` after answering 404. */
    async function ownJob(userId: UserId, id: unknown, res: Response) {
      const jobId = AiJobId.type(id);
      const job = jobId instanceof type.errors ? undefined : await getAiJob(options.db, jobId);
      if (job === undefined || job.book_user_id !== userId) {
        res.status(404).json({ error: "You have no such AI job here." });
        return undefined;
      }
      return job;
    }

    router.post("/jobs/:id/finish", required, async (req: Request, res: Response) => {
      const body = FinishAiJobRequest.type(req.body ?? {});
      if (body instanceof type.errors) {
        res.status(400).json({ error: body.summary });
        return;
      }
      const job = await ownJob(authOf(req).user_id, req.params["id"], res);
      if (job === undefined) return;
      await applyAiJobEvent(
        options.db,
        job.id,
        body.failed === true ? "fail" : "finish",
        options.now(),
      );
      res.json({ state: (await getAiJob(options.db, job.id))?.state ?? job.state });
    });

    router.use(["/organize-ingredients", "/interpret-instructions"], optional);
    /** Traced for the step's job; the plain runner for none, unless a license is required. */
    const stepRunner = async (
      req: Request,
      res: Response,
      jobId: string | undefined,
    ): Promise<AiRunner | undefined> => {
      if (jobId === undefined) {
        if (!options.requireLicense) return runner;
        res.status(403).json({ error: NEEDS_JOB, reason: "unlicensed" });
        return undefined;
      }
      const auth = optionalAuthOf(req);
      if (auth === undefined) {
        res.status(401).json({ error: "Log in to this server first." });
        return undefined;
      }
      const job = await ownJob(auth.user_id, jobId, res);
      if (job === undefined) return undefined;
      return tracedRunner(runner, {
        db: options.db,
        registry: options.registry,
        jobId: job.id,
        requireLicense: options.requireLicense,
        now: options.now,
      });
    };

    runnerFor = stepRunner;
  }

  router.post("/organize-ingredients", async (req: Request, res: Response) => {
    const body = validate(OrganizeIngredientsRequest, req.body);
    if (isInvalid(body)) {
      res.status(400).json({ error: body.errors.summary });
      return;
    }
    const run = await runnerFor(req, res, body.job_id);
    if (run === undefined) return;
    await answer(res, (signal) => organizeIngredients(run, body.items, signal));
  });

  router.post("/interpret-instructions", async (req: Request, res: Response) => {
    const body = validate(InterpretInstructionsRequest, req.body);
    if (isInvalid(body)) {
      res.status(400).json({ error: body.errors.summary });
      return;
    }
    const run = await runnerFor(req, res, body.job_id);
    if (run === undefined) return;
    await answer(res, (signal) => interpretInstructions(run, body, signal));
  });

  return router;
}

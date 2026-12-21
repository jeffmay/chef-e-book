import {
  type AiJob,
  type AiJobControl,
  type AiJobId,
  type Db,
  finishAiJobStep,
  getAiJob,
  type LoadedAiModel,
  startAiJobStep,
  stepRefusal,
} from "@recipe-book/admin";
import type { AnyCompanion } from "@recipe-book/shared";
import {
  AiRunnerError,
  type AiRunner,
  type AiTrace,
  type GenerateObjectRequest,
} from "@recipe-book/ai";

/**
 * The AI jobs with a step running on this instance, so an admin can stop one mid-step. Pausing and
 * stopping are stored in the database, which `tracedRunner` reads before every step, so other
 * instances follow at their next step.
 */
export class AiJobRegistry implements AiJobControl {
  readonly #runner: AiRunner;
  readonly #running = new Map<AiJobId, Set<AbortController>>();

  constructor(runner: AiRunner) {
    this.#runner = runner;
  }

  get model(): string {
    return this.#runner.model;
  }

  /** A controller that `stop` aborts, until `end`. */
  begin(jobId: AiJobId): AbortController {
    const controller = new AbortController();
    const set = this.#running.get(jobId) ?? new Set();
    set.add(controller);
    this.#running.set(jobId, set);
    return controller;
  }

  end(jobId: AiJobId, controller: AbortController): void {
    const set = this.#running.get(jobId);
    set?.delete(controller);
    if (set?.size === 0) this.#running.delete(jobId);
  }

  stop(jobId: AiJobId): void {
    for (const controller of this.#running.get(jobId) ?? []) {
      controller.abort(new AiRunnerError("stopped", "An admin stopped this AI job."));
    }
  }

  /** How many steps are running on this instance. */
  get runningSteps(): number {
    let count = 0;
    for (const set of this.#running.values()) count += set.size;
    return count;
  }

  loadedModels(): Promise<LoadedAiModel[]> {
    return this.#runner.loadedModels();
  }
}

/** Why a job of this state refuses a step, or `undefined` when it takes one. */
export function stateRefusal(job: AiJob): AiRunnerError | undefined {
  switch (job.state) {
    case "running":
      return undefined;
    case "paused":
      return new AiRunnerError("paused", "An admin paused this AI job. Try again later.");
    case "stopped":
      return new AiRunnerError("stopped", "An admin stopped this AI job.");
    case "done":
    case "failed":
      return new AiRunnerError("stopped", "This AI job has finished. Start another.");
  }
}

/**
 * `runner` for one job: before each step it checks the job is running and its license has tokens
 * left, records the step (system prompt, prompt, model, answer, timings and tokens), and lets
 * `registry.stop` abort it.
 */
export function tracedRunner(
  runner: AiRunner,
  options: {
    db: Db;
    registry: AiJobRegistry;
    jobId: AiJobId;
    /** Whether a job without a license is refused (`AI_REQUIRE_LICENSE`). */
    requireLicense: boolean;
    now: () => number;
  },
): AiRunner {
  const { db, registry, jobId, requireLicense, now } = options;
  return {
    model: runner.model,
    status: () => runner.status(),
    loadedModels: () => runner.loadedModels(),

    async generateObject<C extends AnyCompanion>(
      request: GenerateObjectRequest<C>,
    ): Promise<C["type"]["infer"]> {
      const job = await getAiJob(db, jobId);
      if (job === undefined) throw new AiRunnerError("stopped", "This AI job is gone.");
      const refused = stateRefusal(job);
      if (refused !== undefined) throw refused;
      // A job started under no license (AI_REQUIRE_LICENSE was off) has none to check
      if (job.license_id !== null || requireLicense) {
        const limit = await stepRefusal(db, job, now());
        if (limit !== undefined) throw new AiRunnerError(limit.reason, limit.message);
      }

      const stepId = await startAiJobStep(
        db,
        { job_id: jobId, model: runner.model, system: request.system, prompt: request.prompt },
        now(),
      );
      const controller = registry.begin(jobId);
      const traces: AiTrace[] = [];
      const signal =
        request.signal === undefined
          ? controller.signal
          : AbortSignal.any([request.signal, controller.signal]);
      const finish = (error?: unknown) =>
        finishAiJobStep(
          db,
          jobId,
          stepId,
          {
            answer: traces.at(-1)?.answer,
            error_reason:
              error === undefined
                ? undefined
                : error instanceof AiRunnerError
                  ? error.reason
                  : "error",
            total_ms: sum(traces, (trace) => trace.total_ms),
            load_ms: sum(traces, (trace) => trace.load_ms),
            prompt_tokens: sum(traces, (trace) => trace.prompt_tokens) ?? 0,
            answer_tokens: sum(traces, (trace) => trace.answer_tokens) ?? 0,
          },
          now(),
        );
      try {
        const answer = await runner.generateObject({
          ...request,
          signal,
          trace: (trace) => {
            traces.push(trace);
            request.trace?.(trace);
          },
        });
        await finish();
        return answer;
      } catch (error) {
        const reason: unknown = controller.signal.aborted ? controller.signal.reason : error;
        await finish(reason);
        throw reason;
      } finally {
        registry.end(jobId, controller);
      }
    },
  };
}

/** The sum of the values `pick` finds, or `undefined` when there are none. */
function sum(
  traces: readonly AiTrace[],
  pick: (trace: AiTrace) => number | undefined,
): number | undefined {
  const values = traces.map(pick).filter((value) => value !== undefined);
  return values.length === 0 ? undefined : values.reduce((a, b) => a + b, 0);
}

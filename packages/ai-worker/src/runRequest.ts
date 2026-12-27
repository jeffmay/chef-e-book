import {
  AiRunnerError,
  type AiRunner,
  type AiTrace,
  type GenerateObjectRequest,
  interpretRecipe,
  organizeIngredients,
} from "@recipe-book/ai";
import {
  type AnswerRequest,
  type AnyCompanion,
  type ClaimedRequest,
  InterpretInstructionsRequest,
  OrganizeIngredientsRequest,
  type WorkerStep,
} from "@recipe-book/shared";
import { type } from "arktype";

/**
 * `runner`, noting every prompt it is given: what it was asked, what the model answered and what
 * that took, as the steps a job's trace shows. A prompt that is retried after a malformed answer
 * is one step with both answers' tokens, as a licensed job counts them.
 */
export function recordingRunner(
  runner: AiRunner,
  steps: WorkerStep[],
  now: () => number,
): AiRunner {
  return {
    model: runner.model,
    status: () => runner.status(),
    loadedModels: () => runner.loadedModels(),
    async generateObject<C extends AnyCompanion>(
      request: GenerateObjectRequest<C>,
    ): Promise<C["type"]["infer"]> {
      const started = now();
      const traces: AiTrace[] = [];
      const total = (pick: (trace: AiTrace) => number | undefined) => {
        const values = traces.map(pick).filter((value) => value !== undefined);
        return values.length === 0 ? undefined : values.reduce((a, b) => a + b, 0);
      };
      const record = (error?: unknown) => {
        const totalMs = total((trace) => trace.total_ms);
        const loadMs = total((trace) => trace.load_ms);
        const answer = traces.at(-1)?.answer;
        steps.push({
          model: runner.model,
          system: request.system,
          prompt: request.prompt,
          ...(answer !== undefined && { answer }),
          ...(error !== undefined && {
            error_reason: error instanceof AiRunnerError ? error.reason : "error",
          }),
          ...(totalMs !== undefined && { total_ms: totalMs }),
          ...(loadMs !== undefined && { load_ms: loadMs }),
          prompt_tokens: total((trace) => trace.prompt_tokens) ?? 0,
          answer_tokens: total((trace) => trace.answer_tokens) ?? 0,
          started_at: started,
          finished_at: now(),
        });
      };
      try {
        const answer = await runner.generateObject({
          ...request,
          trace: (trace) => {
            traces.push(trace);
            request.trace?.(trace);
          },
        });
        record();
        return answer;
      } catch (error) {
        record(error);
        throw error;
      }
    },
  };
}

/**
 * Runs a claimed request with `runner`: the same prompts the server used to run itself, one or
 * several of them (a recipe's steps and containers are asked in one prompt, then again for what it
 * missed). A failure is an `error_reason`, and the steps taken so far come with either result. It
 * rejects only when `signal` aborts: the request was taken back, so there is nothing to answer.
 */
export async function runClaimedRequest(
  claimed: ClaimedRequest,
  runner: AiRunner,
  signal: AbortSignal,
  now: () => number = Date.now,
): Promise<AnswerRequest> {
  const steps: WorkerStep[] = [];
  const recorded = recordingRunner(runner, steps, now);
  try {
    switch (claimed.kind) {
      case "organize_ingredients": {
        const payload = OrganizeIngredientsRequest.type(claimed.payload);
        if (payload instanceof type.errors) return unreadable(payload.summary);
        return { answer: await organizeIngredients(recorded, payload.items, signal), steps };
      }
      case "interpret_instructions": {
        const payload = InterpretInstructionsRequest.type(claimed.payload);
        if (payload instanceof type.errors) return unreadable(payload.summary);
        return { answer: await interpretRecipe(recorded, payload, signal), steps };
      }
    }
  } catch (error) {
    if (error instanceof AiRunnerError) {
      return { error_reason: error.reason, error: error.message.slice(0, 2000), steps };
    }
    // The worker was told to stop, or something broke that is not the model's doing
    signal.throwIfAborted();
    const message = error instanceof Error ? error.message : String(error);
    return { error_reason: "unavailable", error: message.slice(0, 2000), steps };
  }
}

/** A payload this worker cannot read: the server and worker disagree on a version. */
function unreadable(summary: string): AnswerRequest {
  return {
    error_reason: "invalid_output",
    error: `This worker could not read the request: ${summary}`.slice(0, 2000),
    steps: [],
  };
}

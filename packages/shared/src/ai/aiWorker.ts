import { type } from "arktype";
import { Companion } from "../types/companion.ts";
import { AiJobKind } from "./aiJobs.ts";
import { AiFailureReason } from "./aiStatus.ts";

/**
 * The protocol between the server and an AI worker (`packages/ai-worker`), a program that runs next
 * to a model server and pulls requests from the queue (`docs/serverless-plan.md`). Every call
 * carries the worker's secret as `Authorization: Bearer aiw_…`, made in the admin console.
 */

/** The longest a claim may wait for a request before answering 204. */
export const WORKER_CLAIM_WAIT_MAX_MS = 25_000;

/** `POST /ai/worker/claim`: wait up to `wait_ms` for a request this worker can run. */
export const ClaimRequest = Companion(
  "ClaimRequest",
  type({ "wait_ms?": `0 <= number.integer <= ${WORKER_CLAIM_WAIT_MAX_MS}` }),
);
export type ClaimRequest = typeof ClaimRequest.type.infer;

/**
 * A request handed to a worker (the answer to a claim, or 204 for none). `payload` is the body the
 * app sent to `POST /ai/organize-ingredients` or `/interpret-instructions`, by `kind`.
 */
export const ClaimedRequest = Companion(
  "ClaimedRequest",
  type({
    id: "string > 0",
    job_id: "string > 0",
    kind: AiJobKind.type,
    model: "string > 0",
    payload: "object",
    attempts: "number.integer >= 1",
  }),
);
export type ClaimedRequest = typeof ClaimedRequest.type.infer;

/**
 * `POST /ai/worker/heartbeat`: the worker is up and holds `loaded_models` in memory, and is
 * running these requests, whose leases this renews.
 */
export const HeartbeatRequest = Companion(
  "HeartbeatRequest",
  type({ loaded_models: "string[]", running: "string[]" }),
);
export type HeartbeatRequest = typeof HeartbeatRequest.type.infer;

/**
 * What to stop running: requests whose job an admin paused or stopped, and requests this worker no
 * longer holds (another worker took them over, or they finished). `nudged` says the server has an
 * address to nudge this worker at, so it may stop asking while it has nothing to do.
 */
export const HeartbeatResponse = Companion(
  "HeartbeatResponse",
  type({ cancel: "string[]", "nudged?": "boolean" }),
);
export type HeartbeatResponse = typeof HeartbeatResponse.type.infer;

/** One model prompt a worker ran, for the job's trace (`ai_job_steps`). */
export const WorkerStep = Companion(
  "WorkerStep",
  type({
    model: "string",
    system: "string",
    prompt: "string",
    "answer?": "string",
    "error_reason?": "string",
    "total_ms?": "number >= 0",
    "load_ms?": "number >= 0",
    prompt_tokens: "number.integer >= 0",
    answer_tokens: "number.integer >= 0",
    started_at: "number.epoch",
    finished_at: "number.epoch",
  }),
);
export type WorkerStep = typeof WorkerStep.type.infer;

/**
 * `POST /ai/worker/requests/:id/answer`: what the worker made of a request, with the prompts it
 * took to get there. Either `answer` (the response body of the matching `/ai/*` call) or
 * `error_reason`.
 */
export const AnswerRequest = Companion(
  "AnswerRequest",
  type({
    "answer?": "object",
    "error_reason?": AiFailureReason.type,
    "error?": "string <= 2000",
    steps: WorkerStep.type.array().atMostLength(500),
  }),
);
export type AnswerRequest = typeof AnswerRequest.type.infer;

/** Whether the answer was taken: not when another worker's answer got there first. */
export const AnswerResponse = Companion("AnswerResponse", type({ accepted: "boolean" }));
export type AnswerResponse = typeof AnswerResponse.type.infer;

/** `POST /ai/worker/requests/:id/release`: the worker gives a request back, such as when it shuts down. */
export const ReleaseResponse = Companion("ReleaseResponse", type({ released: "boolean" }));
export type ReleaseResponse = typeof ReleaseResponse.type.infer;

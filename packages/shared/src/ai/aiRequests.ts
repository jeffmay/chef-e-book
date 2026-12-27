import { type } from "arktype";
import { Companion } from "../types/companion.ts";
import { AiFailureReason } from "./aiStatus.ts";

/**
 * With `AI_ENGINE=workers`, `POST /ai/organize-ingredients` and `/interpret-instructions` do not
 * wait for the model: they queue the request for an AI worker and answer 202 with this. The request
 * needs a job (`job_id`). Poll `GET /ai/requests/:id` for the answer.
 */
export const EnqueuedAiRequest = Companion(
  "EnqueuedAiRequest",
  type({ request_id: "string > 0", state: "'queued'" }),
);
export type EnqueuedAiRequest = typeof EnqueuedAiRequest.type.infer;

/**
 * `GET /ai/requests/:id`: where a queued request is. `answer` (when `done`) is exactly what the
 * same call answers when the server runs the model itself; `reason` and `error` (when `failed`)
 * are what its failure answers: a `FAILURE_STATUS` reason (`paused`, `stopped`, `unavailable`, ...)
 * and its words. A request still `queued` or `running` is asked about again a moment later.
 * `waking` names the worker whose machine a queued request is waiting to start.
 */
export const AiRequestStatus = Companion(
  "AiRequestStatus",
  type({
    id: "string > 0",
    state: "'queued' | 'running' | 'done' | 'failed'",
    "waking?": "string",
    "answer?": "object",
    "reason?": AiFailureReason.type,
    "error?": "string",
  }),
);
export type AiRequestStatus = typeof AiRequestStatus.type.infer;

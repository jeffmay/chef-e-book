import { type } from "arktype";
import { Companion } from "../types/companion.ts";
import { EnumCompanion } from "../types/enums.ts";

/**
 * What answers the server's AI requests: nothing, the Ollama the server itself talks to (the
 * request waits for the answer), or `workers`: the AI workers that pull from the server's queue
 * (the request answers 202 and is polled with `GET /ai/requests/:id`).
 */
export const AiEngine = EnumCompanion("AiEngine", ["none", "ollama", "workers"]);
export type AiEngine = typeof AiEngine.type.infer;

/**
 * Why an AI request could not be answered: the model (`unavailable`, `timeout`,
 * `invalid_output`), an admin (`paused`, `stopped`), or the license (`unlicensed`, `over_limit`).
 */
export const AiFailureReason = EnumCompanion("AiFailureReason", [
  "unavailable",
  "timeout",
  "invalid_output",
  "paused",
  "stopped",
  "unlicensed",
  "over_limit",
]);
export type AiFailureReason = typeof AiFailureReason.type.infer;

/** The body of `GET /ai/status`: whether the server can run AI requests right now. */
export const AiStatusResponse = Companion(
  "AiStatusResponse",
  type({
    available: "boolean",
    engine: AiEngine.type,
    "model?": "string",
    /** Why it is not available, in words a person can act on. */
    "reason?": "string",
    /** Whether requests run as jobs (`POST /ai/jobs`), traced and controlled by the server's admins. */
    "jobs?": "boolean",
    /** Whether a job needs a license: a server user in a group holding one (`GET /server-user`). */
    "license_required?": "boolean",
  }),
);
export type AiStatusResponse = typeof AiStatusResponse.type.infer;

/** The body of a failed `POST /ai/...` request. */
export const AiErrorResponse = Companion(
  "AiErrorResponse",
  type({
    error: "string",
    "reason?": AiFailureReason.type,
  }),
);
export type AiErrorResponse = typeof AiErrorResponse.type.infer;

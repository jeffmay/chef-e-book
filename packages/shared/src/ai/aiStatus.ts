import { type } from "arktype";
import { Companion } from "../types/companion.ts";
import { EnumCompanion } from "../types/enums.ts";

/** What answers the server's AI requests. */
export const AiEngine = EnumCompanion("AiEngine", ["none", "ollama"]);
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

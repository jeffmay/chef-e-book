import { type } from "arktype";
import { Companion } from "../types/companion.ts";
import { EnumCompanion } from "../types/enums.ts";

/**
 * A server AI job: one run of a feature for one book, made of steps (one model prompt each). A
 * server that needs a license starts one with `POST /ai/jobs`, then each step names it, so its
 * prompts are traced, it counts against the license, and an admin can pause or stop it.
 */
export const AiJobKind = EnumCompanion("AiJobKind", [
  "organize_ingredients",
  "interpret_instructions",
]);
export type AiJobKind = typeof AiJobKind.type.infer;

/** What became of a job. `running` and `paused` jobs still take steps (a paused one refuses them). */
export const AiJobState = EnumCompanion("AiJobState", [
  "running",
  "paused",
  "stopped",
  "done",
  "failed",
]);
export type AiJobState = typeof AiJobState.type.infer;

/** `POST /ai/jobs`. `group_id` picks which licensed group pays, when the server user is in several. */
export const StartAiJobRequest = Companion(
  "StartAiJobRequest",
  type({
    kind: AiJobKind.type,
    book_id: "0 < string <= 128",
    "book_name?": "string <= 200",
    "group_id?": "string > 0",
  }),
);
export type StartAiJobRequest = typeof StartAiJobRequest.type.infer;

/** The license that pays, absent when the server does not need one and the book user has none. */
export const StartAiJobResponse = Companion(
  "StartAiJobResponse",
  type({ job_id: "string > 0", group_name: "string | null", license_name: "string | null" }),
);
export type StartAiJobResponse = typeof StartAiJobResponse.type.infer;

/** `POST /ai/jobs/:id/finish`: the app is done with a job (`failed` when it gave up). */
export const FinishAiJobRequest = Companion("FinishAiJobRequest", type({ "failed?": "boolean" }));
export type FinishAiJobRequest = typeof FinishAiJobRequest.type.infer;

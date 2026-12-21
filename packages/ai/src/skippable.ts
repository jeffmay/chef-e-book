import { AiRunnerError } from "./aiRunner.ts";

/**
 * Whether a failure is about what was asked, so that leaving it out and carrying on is worthwhile.
 * Anything else (no model, nobody listening) would only fail again on the next item.
 */
export function isSkippable(error: unknown): error is AiRunnerError {
  return (
    error instanceof AiRunnerError &&
    (error.reason === "timeout" || error.reason === "invalid_output")
  );
}

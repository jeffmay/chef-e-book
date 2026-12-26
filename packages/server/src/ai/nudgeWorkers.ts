import {
  type Db,
  markWorkerUnreachable,
  type NudgeTarget,
  recordWorkerHeartbeat,
  WORKER_STALE_MS,
} from "@recipe-book/admin";
import { fromBase64Url, HeartbeatRequest, NUDGE_HEADER, signNudge } from "@recipe-book/shared";
import { type } from "arktype";
import type { ReadonlyDeep } from "type-fest";

/** How long a worker has to answer a nudge: an awake one answers in well under a second. */
export const NUDGE_TIMEOUT_MS = 4000;

export type NudgeOptions = {
  db: Db;
  now: () => number;
  fetch?: typeof fetch | undefined;
  timeoutMs?: number;
};

/**
 * Tells each of `targets` there may be work (`shared/src/ai/aiNudge.ts`), all at once. One that
 * answers is up, and its answer counts as a heartbeat; one that does not is marked unreachable.
 * Never rejects for a worker's sake: a request waits in the queue whether or not a nudge lands.
 */
export async function nudgeWorkers(
  targets: ReadonlyDeep<NudgeTarget[]>,
  options: ReadonlyDeep<NudgeOptions>,
): Promise<void> {
  const { db, now } = options;
  const send = options.fetch ?? globalThis.fetch;
  await Promise.all(
    targets.map(async (target) => {
      try {
        const response = await send(target.nudge_url, {
          method: "POST",
          headers: { [NUDGE_HEADER]: signNudge(fromBase64Url(target.secret_hash), now()) },
          // The address was typed by an admin: the server calls that one and no other
          redirect: "error",
          signal: AbortSignal.timeout(options.timeoutMs ?? NUDGE_TIMEOUT_MS),
        });
        if (!response.ok) throw new Error(`It answered ${response.status}.`);
        const answer = HeartbeatRequest.type(await response.json());
        if (answer instanceof type.errors) throw new Error(answer.summary);
        await recordWorkerHeartbeat(db, target.id, answer.loaded_models, now());
      } catch (error) {
        console.warn(
          `Could not nudge the AI worker ${target.name}:`,
          error instanceof Error ? error.message : error,
        );
        await markWorkerUnreachable(db, target.id, now(), now() - WORKER_STALE_MS);
      }
    }),
  );
}

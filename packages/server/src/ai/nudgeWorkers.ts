import {
  type Db,
  liveWorkerModels,
  markWorkerUnreachable,
  type NudgeTarget,
  recordWorkerAsleep,
  recordWorkerHeartbeat,
  WORKER_STALE_MS,
  wakeGaveUp,
} from "@recipe-book/admin";
import {
  AsleepNudgeResponse,
  fromBase64Url,
  HeartbeatRequest,
  NUDGE_HEADER,
  signNudge,
  signWake,
  WAKE_HEADER,
} from "@recipe-book/shared";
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

/** What became of a nudge: `asleep` and `waking` are a wake relay's answers. */
export type NudgeResult = "awake" | "asleep" | "waking" | "unreachable";

export type NudgeOutcome = { target: NudgeTarget; result: NudgeResult };

/**
 * Tells each of `targets` there may be work (`shared/src/ai/aiNudge.ts`), all at once, asking for a
 * sleeping machine to be woken when `wake` is set. One that answers is up, and its answer counts as
 * a heartbeat; a wake relay may answer that its machine is asleep; one that does not answer is
 * marked unreachable. Never rejects for a worker's sake: a request waits in the queue whether or
 * not a nudge lands.
 */
export async function nudgeWorkers(
  targets: ReadonlyDeep<NudgeTarget[]>,
  options: ReadonlyDeep<NudgeOptions & { wake?: boolean }>,
): Promise<NudgeOutcome[]> {
  const { db, now } = options;
  const send = options.fetch ?? globalThis.fetch;
  return Promise.all(
    targets.map(async (target): Promise<NudgeOutcome> => {
      const outcome = (result: NudgeResult) => ({ target: { ...target }, result });
      try {
        const key = fromBase64Url(target.secret_hash);
        const time = now();
        const response = await send(target.nudge_url, {
          method: "POST",
          headers: {
            [NUDGE_HEADER]: signNudge(key, time),
            ...(options.wake === true && { [WAKE_HEADER]: signWake(key, time) }),
          },
          // The address was typed by an admin: the server calls that one and no other
          redirect: "error",
          signal: AbortSignal.timeout(options.timeoutMs ?? NUDGE_TIMEOUT_MS),
        });
        if (!response.ok) throw new Error(`It answered ${response.status}.`);
        const body: unknown = await response.json();
        const asleep = AsleepNudgeResponse.type(body);
        if (!(asleep instanceof type.errors)) {
          await recordWorkerAsleep(db, target.id, asleep.waking, now());
          return outcome(asleep.waking ? "waking" : "asleep");
        }
        const answer = HeartbeatRequest.type(body);
        if (answer instanceof type.errors) throw new Error(answer.summary);
        await recordWorkerHeartbeat(db, target.id, answer.loaded_models, now());
        return outcome("awake");
      } catch (error) {
        console.warn(
          `Could not nudge the AI worker ${target.name}:`,
          error instanceof Error ? error.message : error,
        );
        await markWorkerUnreachable(db, target.id, now(), now() - WORKER_STALE_MS);
        return outcome("unreachable");
      }
    }),
  );
}

/**
 * Nudges `targets`, and when no worker that serves `model` turns out to be up, asks for the
 * sleeping ones that may be woken to be woken. `since` is how long the work has waited: a wake that
 * failed for it is not tried again (`wakeGaveUp`). Says whether a wake could still bring a worker up.
 */
export async function reachWorkers(
  targets: ReadonlyDeep<NudgeTarget[]>,
  options: ReadonlyDeep<NudgeOptions & { model: string; since: number }>,
): Promise<{ wakeable: boolean }> {
  const { db, model, since, now } = options;
  const asleep = (await nudgeWorkers(targets, options)).filter(
    ({ target, result }) => result === "asleep" && target.can_wake,
  );
  if (asleep.length === 0) return { wakeable: false };
  const live = await liveWorkerModels(db, now() - WORKER_STALE_MS);
  if (live.models.includes(model)) return { wakeable: true };
  const toWake = asleep
    .map(({ target }) => target)
    .filter((target) => !wakeGaveUp(target, since, now()));
  await nudgeWorkers(toWake, { ...options, wake: true });
  return { wakeable: true };
}

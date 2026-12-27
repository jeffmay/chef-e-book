import {
  type Db,
  hasFreePollingWorker,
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
 * Gets one worker onto work that has waited since `since`, going by the order of `targets`
 * (`listNudgeTargets`):
 *
 * 1. the first that is up with room is nudged, and it is the only one;
 * 2. when none is, one sleeping machine that may be woken is: the one already being woken, else the
 *    first whose wake has not already run out on this work (`wakeGaveUp`). So a later one is woken
 *    only after an earlier one has had its whole wake timeout.
 *
 * Workers are tried one at a time, since a nudged one asks for work at once. `firstOnly` wakes none
 * but the first in order: for asking whether AI is available, which is no reason to start a second
 * machine. Says whether a wake could bring a worker up.
 */
export async function reachWorkers(
  targets: ReadonlyDeep<NudgeTarget[]>,
  options: ReadonlyDeep<NudgeOptions & { model: string; since: number; firstOnly?: boolean }>,
): Promise<{ wakeable: boolean }> {
  const { db, model, since, now } = options;
  const asleep: ReadonlyDeep<NudgeTarget>[] = [];
  for (const target of targets) {
    if (target.running >= target.max_concurrency) continue;
    const [outcome] = await nudgeWorkers([target], options);
    if (outcome?.result === "awake") return { wakeable: asleep.length > 0 };
    if (outcome?.result === "asleep" && target.can_wake) asleep.push(target);
  }
  if (asleep.length === 0) return { wakeable: false };
  if (await hasFreePollingWorker(db, model, now() - WORKER_STALE_MS, now())) {
    return { wakeable: true };
  }
  const candidates =
    options.firstOnly === true ? asleep.filter((t) => t.id === targets[0]?.id) : asleep;
  // `waking_since` is as it was listed: the nudges above ask for no wake, so they leave it be
  const beingWoken = candidates.find(
    (t) => t.waking_since !== null && t.waking_since + t.wake_timeout_seconds * 1000 >= now(),
  );
  const toTry =
    beingWoken !== undefined
      ? [beingWoken]
      : candidates.filter((t) => !wakeGaveUp(t, since, now()));
  for (const target of toTry) {
    const [outcome] = await nudgeWorkers([target], { ...options, wake: true });
    // One whose wake cannot even be sent does not hold up the next
    if (outcome?.result !== "unreachable") break;
  }
  return { wakeable: true };
}

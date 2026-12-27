import { type Db, listNudgeTargets, liveWorkerModels, WORKER_STALE_MS } from "@recipe-book/admin";
import { AiRunnerError, type AiRunner } from "@recipe-book/ai";
import { reachWorkers } from "./nudgeWorkers.ts";

/**
 * The runner of a server whose AI runs on workers (`AI_ENGINE=workers`). It answers what the
 * server needs to know about the engine: whether a worker that is up serves the model. It runs
 * nothing: requests are queued (`routes/ai.ts`) and an AI worker (`packages/ai-worker`) runs them
 * next to its own model server. An idle worker that is nudged sends no heartbeats, so `status`
 * nudges them in order to find out whether they are there, when none is known to be up, and wakes the
 * first in order when it sleeps: asking comes before a request, so that machine gets a head start,
 * and no other is started for it. A server with a sleeping worker it can wake is available.
 */
export function createQueueRunner(options: {
  db: Db;
  model: string;
  now: () => number;
  nudgeFetch?: typeof fetch | undefined;
}): AiRunner {
  const { db, model, now } = options;
  return {
    model,
    async status() {
      try {
        let live = await liveWorkerModels(db, now() - WORKER_STALE_MS);
        let wakeable = false;
        if (!live.models.includes(model)) {
          ({ wakeable } = await reachWorkers(await listNudgeTargets(db, model, now()), {
            db,
            now,
            model,
            since: now(),
            firstOnly: true,
            fetch: options.nudgeFetch,
          }));
          live = await liveWorkerModels(db, now() - WORKER_STALE_MS);
        }
        const available = wakeable || live.models.includes(model);
        return {
          available,
          engine: "workers",
          model,
          ...(!available && {
            reason:
              live.models.length === 0
                ? "No AI worker is running."
                : `No AI worker that is running serves ${model}.`,
          }),
        };
      } catch (error) {
        console.warn("Could not read the AI workers:", error);
        return {
          available: false,
          engine: "workers",
          model,
          reason: "The AI workers could not be read.",
        };
      }
    },
    // Each worker's models are on the console's workers page
    loadedModels: () => Promise.resolve([]),
    generateObject() {
      return Promise.reject(
        new AiRunnerError("unavailable", "This server queues AI requests for its AI workers."),
      );
    },
  };
}

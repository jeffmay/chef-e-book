import { type Db, liveWorkerModels, WORKER_STALE_MS } from "@recipe-book/admin";
import { AiRunnerError, type AiRunner } from "@recipe-book/ai";

/**
 * The runner of a server whose AI runs on workers (`AI_ENGINE=workers`). It answers what the
 * server needs to know about the engine: whether a worker that is up serves the model. It runs
 * nothing: requests are queued (`routes/ai.ts`) and an AI worker (`packages/ai-worker`) runs them
 * next to its own model server.
 */
export function createQueueRunner(options: { db: Db; model: string; now: () => number }): AiRunner {
  const { db, model, now } = options;
  return {
    model,
    async status() {
      try {
        const live = await liveWorkerModels(db, now() - WORKER_STALE_MS);
        const available = live.models.includes(model);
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

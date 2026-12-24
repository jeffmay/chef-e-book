import { createOllamaRunner, type AiRunner } from "@recipe-book/ai";
import { parseWorkerConfig } from "./config.ts";
import { createNudgeHandler, listenForNudges, type NudgeListener } from "./nudgeListener.ts";
import { createWorkerServerApi, WorkerApiError } from "./serverApi.ts";
import { createWorker } from "./worker.ts";

/** Runs a worker from the environment until it is told to stop (SIGINT or SIGTERM). */
let config;
try {
  config = parseWorkerConfig(process.env);
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
}

const runners = new Map<string, AiRunner>(
  config.WORKER_MODELS.map((model) => [
    model,
    createOllamaRunner({
      url: config.OLLAMA_URL,
      model,
      timeoutMs: config.AI_TIMEOUT_MS,
      maxConcurrency: config.WORKER_MAX_CONCURRENCY,
    }),
  ]),
);

const worker = createWorker({
  api: createWorkerServerApi({ url: config.WORKER_SERVER_URL, secret: config.WORKER_SECRET }),
  runners,
  maxConcurrency: config.WORKER_MAX_CONCURRENCY,
  heartbeatMs: config.WORKER_HEARTBEAT_MS,
  claimWaitMs: config.WORKER_CLAIM_WAIT_MS,
  nudgeable: config.WORKER_NUDGE_PORT !== undefined,
  idleCheckMs: config.WORKER_IDLE_CHECK_MS,
  log: (message, detail) => console.warn(message, detail ?? ""),
});

let listener: NudgeListener | undefined;
if (config.WORKER_NUDGE_PORT !== undefined) {
  const handler = createNudgeHandler({ secret: config.WORKER_SECRET, onNudge: worker.nudge });
  try {
    listener = await listenForNudges(handler, {
      port: config.WORKER_NUDGE_PORT,
      host: config.WORKER_NUDGE_HOST,
    });
  } catch (error) {
    console.error("Cannot take nudges:", error instanceof Error ? error.message : error);
    process.exit(1);
  }
  console.log(`Taking nudges on ${config.WORKER_NUDGE_HOST}:${listener.port}`);
}

const stop = new AbortController();
for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, () => {
    console.log(`Received ${signal}; giving back what is running and stopping.`);
    stop.abort();
  });
}

console.log(`AI worker serving ${[...runners.keys()].join(", ")} for ${config.WORKER_SERVER_URL}`);
try {
  await worker.run(stop.signal);
} catch (error) {
  console.error(
    error instanceof WorkerApiError && error.kind === "unauthorized"
      ? "The server refused this worker's secret. Check WORKER_SECRET, and that the worker is enabled."
      : error,
  );
  process.exitCode = 1;
} finally {
  await listener?.close();
}

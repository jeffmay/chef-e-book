import { Companion } from "@recipe-book/shared";
import { type } from "arktype";

const PositiveInteger = type("string.integer.parse").to("number.integer >= 1");

/** What a worker is told by its environment (`packages/ai-worker/.env`). */
export const WorkerConfig = Companion(
  "WorkerConfig",
  type({
    /** The sync server whose queue to pull from, such as `https://sync.example.com`. */
    WORKER_SERVER_URL: "string.url",
    /** Made in the admin console (AI workers). Never logged. */
    WORKER_SECRET: "/^aiw_\\S+$/",
    /** Where Ollama listens. */
    OLLAMA_URL: type("string.url").default("http://localhost:11434"),
    /** The models to serve, comma separated; each must be pulled into Ollama. */
    WORKER_MODELS: type("string")
      .pipe((text) => [
        ...new Set(
          text
            .split(",")
            .map((name) => name.trim())
            .filter((name) => name !== ""),
        ),
      ])
      .to("string[] >= 1"),
    /** Requests run at once, which should not exceed what the machine can hold. */
    WORKER_MAX_CONCURRENCY: PositiveInteger.default("1"),
    /** How long one model request may take. */
    AI_TIMEOUT_MS: PositiveInteger.default("120000"),
    /** How often to tell the server this worker is alive (it marks a silent one down). */
    WORKER_HEARTBEAT_MS: PositiveInteger.default("5000"),
    /** How long one claim waits for work (the server allows at most 25 seconds). */
    WORKER_CLAIM_WAIT_MS: type("string.integer.parse")
      .to("1000 <= number.integer <= 25000")
      .default("20000"),
    /**
     * The port to take the server's nudges on. With it, and a nudge address for this worker in the
     * admin console, an idle worker stops asking for work.
     */
    "WORKER_NUDGE_PORT?": type("string.integer.parse").to("1 <= number.integer <= 65535"),
    /** The address that port is open on: this machine only, for Tailscale Funnel to forward to. */
    WORKER_NUDGE_HOST: type("string > 0").default("127.0.0.1"),
    /** How often an idle, nudged worker still checks in. */
    WORKER_IDLE_CHECK_MS: PositiveInteger.default("3600000"),
  }),
);
export type WorkerConfig = typeof WorkerConfig.type.infer;

/** The settings from `env`, or the problems with them (all of them, one per line). */
export function parseWorkerConfig(env: Readonly<Record<string, string | undefined>>): WorkerConfig {
  const parsed = WorkerConfig.type(env);
  if (parsed instanceof type.errors) {
    throw new Error(`The worker is not set up right:\n${parsed.summary}`);
  }
  return parsed;
}

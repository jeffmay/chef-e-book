import type { ServerConfig } from "../config.ts";
import { createDisabledRunner, createOllamaRunner, type AiRunner } from "@recipe-book/ai";

export type AiRunnerConfig = Readonly<
  Pick<
    ServerConfig,
    "AI_ENGINE" | "OLLAMA_URL" | "OLLAMA_MODEL" | "AI_TIMEOUT_MS" | "AI_MAX_CONCURRENCY"
  >
>;

export function createAiRunner(config: AiRunnerConfig): AiRunner {
  switch (config.AI_ENGINE) {
    case "none":
      return createDisabledRunner();
    // Workers need the admin database; the app builds that runner itself (`createQueueRunner`)
    case "workers":
      return createDisabledRunner();
    case "ollama":
      return createOllamaRunner({
        url: config.OLLAMA_URL,
        model: config.OLLAMA_MODEL,
        timeoutMs: config.AI_TIMEOUT_MS,
        maxConcurrency: config.AI_MAX_CONCURRENCY,
      });
  }
}

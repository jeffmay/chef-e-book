import type { ServerConfig } from "../config.ts";
import { createDisabledRunner, type AiRunner } from "./aiRunner.ts";
import { createOllamaRunner } from "./ollamaRunner.ts";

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
    case "ollama":
      return createOllamaRunner({
        url: config.OLLAMA_URL,
        model: config.OLLAMA_MODEL,
        timeoutMs: config.AI_TIMEOUT_MS,
        maxConcurrency: config.AI_MAX_CONCURRENCY,
      });
  }
}

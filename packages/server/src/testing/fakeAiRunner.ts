import type { AnyCompanion } from "@recipe-book/shared";
import type { AiRunner, GenerateObjectRequest } from "../ai/aiRunner.ts";

/** Tokens the fake model reports for every answer. */
export const FAKE_PROMPT_TOKENS = 100;
export const FAKE_ANSWER_TOKENS = 20;

/**
 * A runner whose model answers with `reply`, checked against the schema like the real one, and
 * traced like the real one. `reply` may throw (an `AiRunnerError`) or wait on `gate` first.
 */
export function fakeRunner(reply: (prompt: string) => unknown | Promise<unknown>) {
  const prompts: string[] = [];
  const runner: AiRunner = {
    model: "fake",
    status: async () => ({ available: true, engine: "ollama", model: "fake" }),
    loadedModels: async () => [
      { name: "fake", size_bytes: 2_000_000_000, vram_bytes: 1_500_000_000 },
    ],
    generateObject: async <C extends AnyCompanion>({
      schema,
      prompt,
      signal,
      trace,
    }: GenerateObjectRequest<C>) => {
      prompts.push(prompt);
      signal?.throwIfAborted();
      const answer = await reply(prompt);
      signal?.throwIfAborted();
      trace?.({
        model: "fake",
        answer: JSON.stringify(answer),
        total_ms: 1500,
        load_ms: 200,
        prompt_tokens: FAKE_PROMPT_TOKENS,
        answer_tokens: FAKE_ANSWER_TOKENS,
      });
      return schema.type.assert(answer);
    },
  };
  return { runner, prompts };
}

/**
 * A fake model's answer to an organize prompt: every numbered item under its first candidate. The
 * end-to-end server answers with it.
 */
export function organizeEveryItem(prompt: string): unknown {
  return {
    answers: [...prompt.matchAll(/^Item (\d+):/gm)].map((match) => ({
      item: Number(match[1]),
      decision: "existing",
      candidate: 1,
    })),
  };
}

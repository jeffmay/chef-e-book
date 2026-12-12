import { Companion, type AiStatusResponse, type AnyCompanion } from "@recipe-book/shared";
import { isInvalid, validate } from "@recipe-book/shared/src/yjs/validation.ts";
import { type } from "arktype";
import { AiRunnerError, type AiRunner, type GenerateObjectRequest } from "./aiRunner.ts";
import { createLimiter } from "./limiter.ts";

export type OllamaRunnerOptions = Readonly<{
  /** Where Ollama listens, such as `http://localhost:11434`. */
  url: string;
  model: string;
  /** How long one model request may take, not counting time spent waiting for a slot. */
  timeoutMs: number;
  maxConcurrency: number;
  fetch?: typeof fetch;
}>;

type FetchInit = NonNullable<Parameters<typeof fetch>[1]>;

const STATUS_TIMEOUT_MS = 5000;

type Sampling = Readonly<{ temperature: number; seed: number; repeat_penalty?: number }>;

const FIRST_TRY: Sampling = { temperature: 0, seed: 0 };
/** Asking the same way again would only get the same answer. */
const SECOND_TRY: Sampling = { temperature: 0.3, seed: 1, repeat_penalty: 1.15 };

const ChatResponse = Companion(
  "ChatResponse",
  type({ message: { content: "string" }, "done_reason?": "string" }),
);

const TagsResponse = Companion("TagsResponse", type({ models: type({ name: "string" }).array() }));

/** Ollama lists a model pulled without a tag as `<name>:latest`. */
function withTag(model: string): string {
  return model.includes(":") ? model : `${model}:latest`;
}

export function createOllamaRunner(options: OllamaRunnerOptions): AiRunner {
  const { model, timeoutMs, maxConcurrency } = options;
  const baseUrl = options.url.replace(/\/+$/, "");
  const send = options.fetch ?? globalThis.fetch;
  const limit = createLimiter(maxConcurrency);

  async function request(
    path: string,
    init: FetchInit,
    timeout: number,
    signal?: AbortSignal,
  ): Promise<unknown> {
    const deadline = AbortSignal.timeout(timeout);
    try {
      const response = await send(`${baseUrl}${path}`, {
        ...init,
        signal: signal ? AbortSignal.any([signal, deadline]) : deadline,
      });
      if (!response.ok) {
        const detail = await response.text();
        throw new AiRunnerError("unavailable", `Ollama answered ${response.status}: ${detail}`);
      }
      return await response.json();
    } catch (error) {
      if (error instanceof AiRunnerError) throw error;
      // The caller gave up; hand their reason back rather than calling it a failure
      signal?.throwIfAborted();
      if (deadline.aborted) {
        throw new AiRunnerError("timeout", `Ollama did not answer within ${timeout} ms.`, {
          cause: error,
        });
      }
      if (error instanceof SyntaxError) {
        throw new AiRunnerError("invalid_output", "Ollama did not answer with JSON.", {
          cause: error,
        });
      }
      throw new AiRunnerError("unavailable", "Ollama is not reachable from the server.", {
        cause: error,
      });
    }
  }

  async function attempt<C extends AnyCompanion>(
    { system, prompt, schema, maxTokens, signal }: GenerateObjectRequest<C>,
    format: unknown,
    sampling: Sampling,
  ): Promise<C["type"]["infer"]> {
    const body = JSON.stringify({
      model,
      messages: [
        { role: "system", content: system },
        { role: "user", content: prompt },
      ],
      stream: false,
      format,
      // A thinking model would otherwise spend most of its time on reasoning nobody reads
      think: false,
      options: { ...sampling, ...(maxTokens !== undefined && { num_predict: maxTokens }) },
    });
    const reply = validate(
      ChatResponse,
      await request(
        "/api/chat",
        { method: "POST", headers: { "Content-Type": "application/json" }, body },
        timeoutMs,
        signal,
      ),
    );
    if (isInvalid(reply)) throw new AiRunnerError("invalid_output", reply.message);
    if (reply.done_reason === "length") {
      throw new AiRunnerError("invalid_output", "The model's answer ran too long and was cut off.");
    }

    let content: unknown;
    try {
      content = JSON.parse(reply.message.content);
    } catch (error) {
      throw new AiRunnerError("invalid_output", "The model did not answer with JSON.", {
        cause: error,
      });
    }
    const answer = validate(schema, content);
    if (isInvalid(answer)) throw new AiRunnerError("invalid_output", answer.message);
    return answer;
  }

  return {
    async status(): Promise<AiStatusResponse> {
      const unavailable = (reason: string): AiStatusResponse => ({
        available: false,
        engine: "ollama",
        model,
        reason,
      });
      let tags: unknown;
      try {
        tags = await request("/api/tags", { method: "GET" }, STATUS_TIMEOUT_MS);
      } catch (error) {
        console.warn("Could not check Ollama:", error);
        return unavailable("Ollama is not reachable from the server.");
      }
      const listed = validate(TagsResponse, tags);
      if (isInvalid(listed)) return unavailable("Ollama sent an unexpected list of models.");
      if (!listed.models.some((entry) => withTag(entry.name) === withTag(model))) {
        return unavailable(`The model is not downloaded. Run: ollama pull ${model}`);
      }
      return { available: true, engine: "ollama", model };
    },

    async generateObject<C extends AnyCompanion>(
      generate: GenerateObjectRequest<C>,
    ): Promise<C["type"]["infer"]> {
      const format = generate.schema.type.toJsonSchema();
      return limit(async () => {
        generate.signal?.throwIfAborted();
        try {
          return await attempt(generate, format, FIRST_TRY);
        } catch (error) {
          // A malformed answer is worth one more try; other failures would only repeat
          if (!(error instanceof AiRunnerError) || error.reason !== "invalid_output") throw error;
          return attempt(generate, format, SECOND_TRY);
        }
      });
    },
  };
}

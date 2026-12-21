import type { AiFailureReason, AiStatusResponse, AnyCompanion } from "@recipe-book/shared";

export class AiRunnerError extends Error {
  readonly reason: AiFailureReason;

  constructor(reason: AiFailureReason, message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "AiRunnerError";
    this.reason = reason;
  }
}

export type GenerateObjectRequest<C extends AnyCompanion> = Readonly<{
  /** Instructions that stay the same between requests. */
  system: string;
  /** What this request is about. */
  prompt: string;
  /** The shape the answer must have. It is sent to the model and checked on the way back. */
  schema: C;
  /** The most the model may write. A model stuck repeating itself is cut off here, not by the clock. */
  maxTokens?: number;
  signal?: AbortSignal;
  /** Told about every answer the model gives (a retry gives a second), for tracing. */
  trace?: (trace: AiTrace) => void;
}>;

/** One answer from the model: what it said and what it took. */
export type AiTrace = {
  model: string;
  /** The answer as the model wrote it, before it was checked. */
  answer: string;
  /** The whole request, and loading the model, in milliseconds (when the engine says). */
  total_ms?: number;
  load_ms?: number;
  prompt_tokens: number;
  answer_tokens: number;
};

/** A model loaded in the engine's memory now. */
export type LoadedModel = {
  name: string;
  size_bytes: number;
  vram_bytes: number;
  /** When it will be unloaded if unused (ISO 8601), when the engine says. */
  expires_at?: string;
};

/** Runs a language model for the server's AI endpoints. */
export interface AiRunner {
  /** The model requests go to (`none` when AI is off). */
  readonly model: string;
  /** Whether requests can be answered right now. Never rejects. */
  status(): Promise<AiStatusResponse>;
  /** The models the engine has loaded now; empty when it cannot say. Never rejects. */
  loadedModels(): Promise<LoadedModel[]>;
  /** Asks the model for a value matching `schema`. Rejects with an {@link AiRunnerError}. */
  generateObject<C extends AnyCompanion>(
    request: GenerateObjectRequest<C>,
  ): Promise<C["type"]["infer"]>;
}

const DISABLED_REASON = "Server AI is turned off (AI_ENGINE=none).";

export function createDisabledRunner(): AiRunner {
  return {
    model: "none",
    status: async () => ({ available: false, engine: "none", reason: DISABLED_REASON }),
    loadedModels: async () => [],
    generateObject: async () => {
      throw new AiRunnerError("unavailable", DISABLED_REASON);
    },
  };
}

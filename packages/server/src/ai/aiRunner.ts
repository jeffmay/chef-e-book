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
}>;

/** Runs a language model for the server's AI endpoints. */
export interface AiRunner {
  /** Whether requests can be answered right now. Never rejects. */
  status(): Promise<AiStatusResponse>;
  /** Asks the model for a value matching `schema`. Rejects with an {@link AiRunnerError}. */
  generateObject<C extends AnyCompanion>(
    request: GenerateObjectRequest<C>,
  ): Promise<C["type"]["infer"]>;
}

const DISABLED_REASON = "Server AI is turned off (AI_ENGINE=none).";

export function createDisabledRunner(): AiRunner {
  return {
    status: async () => ({ available: false, engine: "none", reason: DISABLED_REASON }),
    generateObject: async () => {
      throw new AiRunnerError("unavailable", DISABLED_REASON);
    },
  };
}

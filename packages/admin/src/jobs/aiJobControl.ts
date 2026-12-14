import type { AiJobId } from "../types/ids.ts";

/** A model the AI engine has loaded now. */
export type LoadedAiModel = {
  name: string;
  size_bytes: number;
  vram_bytes: number;
  /** When it will be unloaded if unused (ISO 8601), when the engine says. */
  expires_at?: string;
};

/**
 * What the console needs from the sync server's AI: stopping a job's step in flight (pausing and
 * stopping are stored in the database, which every instance reads before each step) and what the
 * engine has loaded. The server implements it (`AiJobRegistry`).
 */
export interface AiJobControl {
  /** The model new jobs use. */
  readonly model: string;
  /** Aborts the job's steps running on this instance. */
  stop(jobId: AiJobId): void;
  /** Never rejects; empty when the engine cannot say. */
  loadedModels(): Promise<LoadedAiModel[]>;
}

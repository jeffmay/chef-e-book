import {
  AI_JOB_IDLE_MS,
  type AiQueueSweep,
  type Db,
  sweepAiJobs,
  sweepAiQueue,
} from "@recipe-book/admin";
import { loadAndPublishSigningKeys, signingKeyOptions } from "../auth/signingKeys.ts";
import type { ServerConfig } from "../config.ts";
import type { DocumentStore } from "../storage/types.ts";

const DAY_MS = 24 * 60 * 60 * 1000;

export type SweepResult = {
  finished: number;
  cleared: number;
  queue: AiQueueSweep;
  key_ids: string[];
};

/**
 * What the long-running server does every hour, for a deployment with no process to run a timer:
 * rotates the token signing keys when due and publishes their public halves (so the edge, which
 * only reads them, sees a new key before any token is signed with it, even if no API instance has
 * started), finishes AI jobs the app left running, and clears prompts and answers past
 * `AI_JOB_RETENTION_DAYS` (what they used is kept), and does the AI queue's upkeep (`sweepAiQueue`,
 * which a scheduled function also runs every minute). Safe to run on any number of instances at once.
 */
export async function runSweep(
  config: ServerConfig,
  db: Db,
  stores: { server_keys: DocumentStore; public_keys: DocumentStore },
  now: () => number = Date.now,
): Promise<SweepResult> {
  const at = now();
  const ring = await loadAndPublishSigningKeys(stores.server_keys, stores.public_keys, {
    ...signingKeyOptions(config.TOKEN_KEY_ROTATION_DAYS, config.ACCESS_TOKEN_TTL_SECONDS),
    now: at,
  });
  const swept = await sweepAiJobs(db, at, {
    idleBefore: at - AI_JOB_IDLE_MS,
    resultsBefore: at - config.AI_JOB_RETENTION_DAYS * DAY_MS,
  });
  const queue = await sweepAiQueue(db, at);
  return { ...swept, queue, key_ids: ring.jwks().keys.map((key) => key.kid) };
}

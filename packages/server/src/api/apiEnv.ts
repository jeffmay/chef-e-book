import { type AiQueueSweep, type Db, openDb, sweepAiQueue } from "@recipe-book/admin";
import { createAiRunner } from "../ai/createAiRunner.ts";
import { createNetlifyCoordination } from "../coordination/blobs/netlifyCoordination.ts";
import { parseServerConfig, type ServerConfig } from "../config.ts";
import { createNetlifyStores } from "../storage/netlifyStores.ts";
import { openApiApp, type ApiApp } from "./openApiApp.ts";
import { runSweep, type SweepResult } from "./runSweep.ts";

/**
 * Connections one warm function instance holds to Postgres. An instance serves one request at a
 * time (a transaction needs a second connection beside a query it has not awaited), and many
 * instances run at once, so a small fixed number keeps the total within the database's limit.
 */
export const FUNCTION_POOL_MAX = 2;

export type Env = Readonly<Record<string, string | undefined>>;

/** What a function needs from its settings, checked: Blobs for state, Postgres for the admin data. */
export function functionConfig(env: Env): ServerConfig & { NETLIFY_PROJECT_ID: string } {
  const config = parseServerConfig(env);
  if (config.STORAGE_ENGINE !== "netlify-blobs" || !config.NETLIFY_PROJECT_ID) {
    throw new Error("A function needs STORAGE_ENGINE=netlify-blobs and NETLIFY_PROJECT_ID");
  }
  if (!/^postgres(ql)?:\/\//.test(config.DATABASE_URL)) {
    // A PGlite folder or memory would be a different, short-lived database in every instance
    throw new Error("A function needs DATABASE_URL to be a postgres:// URL");
  }
  return { ...config, NETLIFY_PROJECT_ID: config.NETLIFY_PROJECT_ID };
}

/**
 * The API app from a function's settings: the server's own variables (`PUBLIC_URL`, `CORS_ORIGINS`,
 * `WEBAUTHN_*`, `DATABASE_URL`, ...) plus `STORAGE_ENGINE=netlify-blobs` and `NETLIFY_PROJECT_ID`.
 * It does not migrate (`npm run db:migrate` does, at deploy). Give `DATABASE_URL` a pooled
 * connection string: every warm instance holds up to `FUNCTION_POOL_MAX` connections of its own.
 *
 * A function reaches no model server of yours: set `AI_ENGINE=workers` (requests are queued for AI
 * workers) or `none`. `ollama` needs an `OLLAMA_URL` the function can reach, within its timeout.
 */
export async function openApiAppFromEnv(env: Env): Promise<ApiApp> {
  const config = functionConfig(env);
  const stores = createNetlifyStores(config.NETLIFY_PROJECT_ID);
  return openApiApp({
    config,
    db: openDb(config.DATABASE_URL, { pool_max: FUNCTION_POOL_MAX }),
    stores: { ...stores, server_keys: stores.server_keys() },
    coordination: createNetlifyCoordination(config.NETLIFY_PROJECT_ID),
    aiRunner: createAiRunner(config),
  });
}

/**
 * One run of the AI queue's upkeep (`sweepAiQueue`) from a function's settings: marks silent
 * workers down and ends requests no worker will ever run. Scheduled every minute.
 */
export async function runQueueSweepFromEnv(env: Env): Promise<AiQueueSweep> {
  const config = functionConfig(env);
  const db: Db = openDb(config.DATABASE_URL, { pool_max: 1 });
  try {
    return await sweepAiQueue(db, Date.now());
  } finally {
    await db.close();
  }
}

/** One run of the hourly sweep from a function's settings, with its own short-lived connection. */
export async function runSweepFromEnv(env: Env): Promise<SweepResult> {
  const config = functionConfig(env);
  const stores = createNetlifyStores(config.NETLIFY_PROJECT_ID);
  const db: Db = openDb(config.DATABASE_URL, { pool_max: 1 });
  try {
    return await runSweep(config, db, { ...stores, server_keys: stores.server_keys() });
  } finally {
    await db.close();
  }
}

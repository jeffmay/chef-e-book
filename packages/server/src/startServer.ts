import { serve } from "@hono/node-server";
import {
  AI_JOB_IDLE_MS,
  adminIssuer,
  createAdminApp,
  type Db,
  ensureBootstrapAdmin,
  loadSecretBox,
  type SecretBox,
  sweepAiJobs,
  sweepAiQueue,
  terminalPrompter,
} from "@recipe-book/admin";
import { KEY_REFRESH_MS } from "./api/openApiApp.ts";
import { NODE_ADAPTER_OPTIONS } from "./http/createHttpApp.ts";
import { exitOnStartupFailure, openAdminDb } from "./admin/openAdminDb.ts";
import type { AiRunner } from "@recipe-book/ai";
import { createApp } from "./app.ts";
import { openSigningKeyHolder } from "./auth/signingKeyHolder.ts";
import { loadAndPublishSigningKeys, signingKeyOptions } from "./auth/signingKeys.ts";
import type { ServerConfig } from "./config.ts";
import type { RecipeExtractor } from "@recipe-book/shared";
import { createNetlifyCoordination } from "./coordination/blobs/netlifyCoordination.ts";
import { blobsTokenFrom } from "./storage/blobsToken.ts";
import { createDocumentStore } from "./storage/index.ts";

const AI_SWEEP_MS = 60 * 60 * 1000;
/** How often the AI queue is tidied: silent workers marked down, hopeless requests ended. */
const AI_QUEUE_SWEEP_MS = 15 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

export type StartServerOptions = {
  config: ServerConfig;
  aiRunner: AiRunner;
  /** Reads recipes from web pages. Without it, JustTheRecipe does. */
  recipeExtractor?: RecipeExtractor;
  /** Whether a first start may ask at the terminal for the bootstrap admin. */
  interactive: boolean;
  /**
   * Runs once the admin database is migrated and before the console decides whether to open: how
   * the end-to-end tests make their bootstrap admin.
   */
  seed?: (db: Db, box: SecretBox) => Promise<void>;
};

/**
 * Opens and migrates the admin database (or exits, saying why, when it cannot), makes the bootstrap admin on a first start at a terminal,
 * loads the signing keys (and reloads them hourly), and listens on `PORT`, and on `ADMIN_PORT`
 * once there is a bootstrap admin. Every hour it finishes AI jobs left running and clears prompts
 * and answers past `AI_JOB_RETENTION_DAYS`.
 */
export async function startServer(options: StartServerOptions): Promise<void> {
  const { config, aiRunner, recipeExtractor } = options;
  const adminDb = await openAdminDb(config.DATABASE_URL).catch(exitOnStartupFailure);

  const keyStore = createDocumentStore(undefined, "server_keys");
  const secretBox = await loadSecretBox(keyStore);
  await options.seed?.(adminDb, secretBox);
  // On a first start at a terminal this runs the wizard that creates the bootstrap admin
  const consoleOpen = await ensureBootstrapAdmin({
    db: adminDb,
    box: secretBox,
    issuer: adminIssuer(config.ADMIN_PUBLIC_URL),
    interactive: options.interactive,
    prompter: () => terminalPrompter(),
  });
  const keyOptions = signingKeyOptions(
    config.TOKEN_KEY_ROTATION_DAYS,
    config.ACCESS_TOKEN_TTL_SECONDS,
  );
  // The public keys go to their own store, which the edge reads (and the seeds' store it never does)
  const publicKeyStore = createDocumentStore(undefined, "public_keys");
  const signingKeys = await openSigningKeyHolder(
    () => loadAndPublishSigningKeys(keyStore, publicKeyStore, keyOptions),
    { refresh_ms: KEY_REFRESH_MS },
  );
  // Re-read the keys every hour, so a long-running server rotates on schedule and every instance
  // sharing the store picks up a key another one made.
  setInterval(() => {
    signingKeys.refresh().catch((e: unknown) => {
      console.error("Could not refresh the token signing keys", e);
    });
  }, KEY_REFRESH_MS).unref();

  // Instances sharing Netlify Blobs share their locks, codes and attempt counts too
  const coordination =
    config.STORAGE_ENGINE === "netlify-blobs" && config.NETLIFY_PROJECT_ID
      ? createNetlifyCoordination(config.NETLIFY_PROJECT_ID, blobsTokenFrom(process.env))
      : undefined;
  const { app, auth, directory, aiJobs } = createApp({
    config,
    ...(coordination !== undefined && { coordination }),
    stores: {
      books: createDocumentStore(),
      users: createDocumentStore(undefined, "users"),
      auth_state: createDocumentStore(undefined, "auth_state"),
      book_access: createDocumentStore(undefined, "book_access"),
    },
    ring: signingKeys.ring,
    aiRunner,
    ...(recipeExtractor !== undefined && { recipeExtractor }),
    adminDb,
  });

  // Every hour: finish AI jobs the app left running, and clear prompts and answers past
  // AI_JOB_RETENTION_DAYS (what they used is kept)
  setInterval(() => {
    const now = Date.now();
    sweepAiJobs(adminDb, now, {
      idleBefore: now - AI_JOB_IDLE_MS,
      resultsBefore: now - config.AI_JOB_RETENTION_DAYS * DAY_MS,
    }).catch((e: unknown) => console.error("Could not sweep AI jobs", e));
  }, AI_SWEEP_MS).unref();

  setInterval(() => {
    sweepAiQueue(adminDb, Date.now()).catch((e: unknown) =>
      console.error("Could not sweep the AI queue", e),
    );
  }, AI_QUEUE_SWEEP_MS).unref();

  serve({ fetch: app.fetch, port: config.PORT, ...NODE_ADAPTER_OPTIONS }, () => {
    console.log(`Recipe Book sync server listening on port ${config.PORT}`);
  });

  if (consoleOpen) {
    const admin = createAdminApp({
      db: adminDb,
      box: secretBox,
      publicUrl: config.ADMIN_PUBLIC_URL,
      trustProxy: config.ADMIN_TRUST_PROXY,
      directory,
      jobControl: aiJobs,
      limiter: (namespace, limiterOptions) => auth.coordination.limiter(namespace, limiterOptions),
    });
    serve({ fetch: admin.fetch, port: config.ADMIN_PORT, ...NODE_ADAPTER_OPTIONS }, () => {
      console.log(`Recipe Book admin console listening on port ${config.ADMIN_PORT}`);
    });
  }
}

import { exitOnStartupFailure, openAdminDb } from "./admin/openAdminDb.ts";
import {
  AI_JOB_IDLE_MS,
  adminIssuer,
  createAdminApp,
  ensureBootstrapAdmin,
  loadSecretBox,
  sweepAiJobs,
  terminalPrompter,
} from "@recipe-book/admin";
import { createAiRunner } from "./ai/createAiRunner.ts";
import { createApp } from "./app.ts";
import { loadSigningKeys, signingKeyOptions } from "./auth/signingKeys.ts";
import config from "./config.ts";
import { createDocumentStore } from "./storage/index.ts";

const KEY_REFRESH_MS = 60 * 60 * 1000;
const AI_SWEEP_MS = 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

const adminDb = await openAdminDb(config.DATABASE_URL).catch(exitOnStartupFailure);

const keyStore = createDocumentStore(undefined, "server_keys");
const secretBox = await loadSecretBox(keyStore);
// On a first start at a terminal this runs the wizard that creates the bootstrap admin
const consoleOpen = await ensureBootstrapAdmin({
  db: adminDb,
  box: secretBox,
  issuer: adminIssuer(config.ADMIN_PUBLIC_URL),
  interactive: process.stdin.isTTY === true && process.stdout.isTTY === true,
  prompter: () => terminalPrompter(),
});
const keyOptions = signingKeyOptions(
  config.TOKEN_KEY_ROTATION_DAYS,
  config.ACCESS_TOKEN_TTL_SECONDS,
);
let signingKeys = await loadSigningKeys(keyStore, keyOptions);
// Re-read the keys every hour, so a long-running server rotates on schedule and every instance
// sharing the store picks up a key another one made.
setInterval(() => {
  loadSigningKeys(keyStore, keyOptions).then(
    (ring) => (signingKeys = ring),
    (e: unknown) => console.error("Could not refresh the token signing keys", e),
  );
}, KEY_REFRESH_MS).unref();

const { app, directory, aiJobs } = createApp({
  config,
  stores: {
    books: createDocumentStore(),
    users: createDocumentStore(undefined, "users"),
    auth_state: createDocumentStore(undefined, "auth_state"),
    book_access: createDocumentStore(undefined, "book_access"),
  },
  ring: () => signingKeys,
  aiRunner: createAiRunner(config),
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

app.listen(config.PORT, () => {
  console.log(`Recipe Book sync server listening on port ${config.PORT}`);
});

if (consoleOpen) {
  createAdminApp({
    db: adminDb,
    box: secretBox,
    publicUrl: config.ADMIN_PUBLIC_URL,
    trustProxy: config.ADMIN_TRUST_PROXY,
    directory,
    jobControl: aiJobs,
  }).listen(config.ADMIN_PORT, () => {
    console.log(`Recipe Book admin console listening on port ${config.ADMIN_PORT}`);
  });
}

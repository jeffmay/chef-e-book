import {
  adminIssuer,
  BootstrapError,
  loadSecretBox,
  migrate,
  openDb,
  terminalPrompter,
  type WizardDeps,
} from "@recipe-book/admin";
import config from "../envConfig.ts";
import { createDocumentStore } from "../storage/index.ts";

/**
 * Runs one admin wizard from the command line against the server's own database and key store
 * (the same `.env`), then closes them. A refusal is printed and exits with code 1.
 */
export async function runAdminCommand(
  wizard: (deps: WizardDeps) => Promise<unknown>,
): Promise<void> {
  const db = openDb(config.DATABASE_URL);
  const prompter = terminalPrompter();
  try {
    await migrate(db);
    const box = await loadSecretBox(createDocumentStore(undefined, "server_keys"));
    await wizard({ db, box, prompter, issuer: adminIssuer(config.ADMIN_PUBLIC_URL) });
  } catch (error) {
    if (!(error instanceof BootstrapError)) throw error;
    console.error(error.message);
    process.exitCode = 1;
  } finally {
    prompter.close();
    await db.close();
  }
}

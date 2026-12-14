import { BootstrapError } from "./bootstrapAdmin.ts";
import { getBootstrapAdmin } from "../serverUsers/serverUserRepository.ts";
import type { Prompter } from "./prompter.ts";
import { runBootstrapWizard, type WizardDeps } from "./wizard.ts";

export type EnsureBootstrapOptions = Omit<WizardDeps, "prompter"> & {
  /** Whether someone is at a terminal to answer the wizard. */
  interactive: boolean;
  /** Made only when the wizard runs, so a server without a terminal never opens stdin. */
  prompter: () => Prompter;
  log?: (message: string) => void;
};

/**
 * Makes sure the server has a bootstrap admin before the console opens. On a first start at a
 * terminal it runs the wizard; without a terminal it says how to run it and answers `false`, and
 * the console stays closed (the sync server runs either way).
 */
export async function ensureBootstrapAdmin(options: EnsureBootstrapOptions): Promise<boolean> {
  const log = options.log ?? console.log;
  if ((await getBootstrapAdmin(options.db)) !== undefined) return true;
  if (!options.interactive) {
    log(
      "The admin console is closed: this server has no bootstrap admin yet. " +
        "Run `npm run admin:setup` at a terminal (stop the server first when DATABASE_URL is pglite://).",
    );
    return false;
  }
  const prompter = options.prompter();
  try {
    await runBootstrapWizard({ ...options, prompter });
    return true;
  } catch (error) {
    // Another instance sharing the database finished its wizard first
    if (!(error instanceof BootstrapError) || error.reason !== "exists") throw error;
    log("Another server made the bootstrap admin first. The admin console is open.");
    return true;
  } finally {
    prompter.close();
  }
}

/** How the server is named in authenticator apps: `Recipe Book admin (<host>)`. */
export function adminIssuer(adminPublicUrl: string): string {
  return `Recipe Book admin (${new URL(adminPublicUrl).host})`;
}

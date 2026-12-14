import QRCode from "qrcode";
import type { ReadonlyDeep } from "type-fest";
import { passwordProblem } from "../crypto/password.ts";
import { generateTotpSecret, otpauthUri } from "../crypto/totp.ts";
import {
  findServerUserByUsername,
  getBootstrapAdmin,
  type ServerUser,
} from "../serverUsers/serverUserRepository.ts";
import {
  BootstrapError,
  type BootstrapDeps,
  bootstrapUsernameProblem,
  createBootstrapAdmin,
  resetBootstrapAdmin,
} from "./bootstrapAdmin.ts";
import type { Prompter } from "./prompter.ts";

/** How many wrong answers to one question the wizard takes before giving up. */
const MAX_TRIES = 5;

export type WizardDeps = BootstrapDeps & {
  prompter: Prompter;
  /** Names the server in the authenticator app, such as `Recipe Book admin (chef.example)`. */
  issuer: string;
  generateSecret?: () => string;
  /** Draws the QR code for the terminal. */
  renderQr?: (text: string) => Promise<string>;
};

function terminalQr(text: string): Promise<string> {
  return QRCode.toString(text, { type: "terminal", small: true });
}

/** Asks until `problem` finds nothing wrong with the answer, up to {@link MAX_TRIES} times. */
async function askUntil(
  prompter: Prompter,
  question: string,
  problem: (answer: string) => Promise<string | undefined> | string | undefined,
  hidden = false,
): Promise<string> {
  for (let tries = 0; tries < MAX_TRIES; tries++) {
    const answer = await prompter.ask(question, { hidden });
    const found = await problem(answer);
    if (found === undefined) return answer;
    prompter.say(found);
  }
  throw new BootstrapError("Too many tries. Nothing was changed.");
}

async function askNewPassword(prompter: Prompter): Promise<string> {
  for (let tries = 0; tries < MAX_TRIES; tries++) {
    const password = await askUntil(prompter, "Password: ", passwordProblem, true);
    const again = await prompter.ask("Password again: ", { hidden: true });
    if (again === password) return password;
    prompter.say("The passwords do not match.");
  }
  throw new BootstrapError("Too many tries. Nothing was changed.");
}

/**
 * Shows a new TOTP secret to scan and asks for a code from it until `save` accepts one. Each code
 * is tried against `save` itself, so a code is checked against the clock when it is saved.
 */
async function enrollTotp(
  deps: ReadonlyDeep<WizardDeps>,
  accountName: string,
  save: (secret: string, code: string) => Promise<ServerUser>,
): Promise<ServerUser> {
  const secret = (deps.generateSecret ?? generateTotpSecret)();
  const uri = otpauthUri(secret, accountName, deps.issuer);
  deps.prompter.say("Scan this with an authenticator app:");
  deps.prompter.say(await (deps.renderQr ?? terminalQr)(uri));
  deps.prompter.say(`Or enter this key by hand: ${secret}`);
  for (let tries = 0; tries < MAX_TRIES; tries++) {
    const code = await deps.prompter.ask("Code from the app: ");
    try {
      return await save(secret, code);
    } catch (error) {
      if (!(error instanceof BootstrapError) || error.reason !== "wrong_code") throw error;
      deps.prompter.say(error.message);
    }
  }
  throw new BootstrapError("Too many tries. Nothing was changed.");
}

/**
 * The first-run wizard: creates the bootstrap admin, the server user that holds `owner/*` and that
 * the console can never remove. Keep it for emergencies; give everyday admins their own accounts.
 */
export async function runBootstrapWizard(deps: ReadonlyDeep<WizardDeps>): Promise<ServerUser> {
  const { prompter, db } = deps;
  if ((await getBootstrapAdmin(db)) !== undefined) {
    throw new BootstrapError(
      "This server already has a bootstrap admin. Use admin:reset-bootstrap.",
      "exists",
    );
  }
  prompter.say("Create the server's bootstrap admin.");
  prompter.say(
    "It holds owner/* and can never be removed from the console. Keep it for emergencies.",
  );
  const username = await askUntil(prompter, "Username: ", async (answer) => {
    const problem = bootstrapUsernameProblem(answer);
    if (problem !== undefined) return problem;
    return (await findServerUserByUsername(db, answer.toLowerCase())) === undefined
      ? undefined
      : "That username is taken.";
  });
  const password = await askNewPassword(prompter);
  const admin = await enrollTotp(deps, username.toLowerCase(), (totp_secret, totp_code) =>
    createBootstrapAdmin(deps, { username, password, totp_secret, totp_code }),
  );
  prompter.say(`Created ${admin.username}. Log in to the admin console with it.`);
  return admin;
}

/** Gives the bootstrap admin a new password and authenticator, and logs it out everywhere. */
export async function runBootstrapResetWizard(deps: ReadonlyDeep<WizardDeps>): Promise<ServerUser> {
  const admin = await getBootstrapAdmin(deps.db);
  if (admin === undefined) {
    throw new BootstrapError("This server has no bootstrap admin yet. Run admin:setup.");
  }
  deps.prompter.say(`Reset the password and authenticator of ${admin.username}.`);
  const password = await askNewPassword(deps.prompter);
  const reset = await enrollTotp(deps, admin.username, (totp_secret, totp_code) =>
    resetBootstrapAdmin(deps, { password, totp_secret, totp_code }),
  );
  deps.prompter.say(`Reset ${reset.username}. Its console sessions have ended.`);
  return reset;
}

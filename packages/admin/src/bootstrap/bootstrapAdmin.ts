import { type Argon2idParams, Username } from "@recipe-book/shared";
import { type } from "arktype";
import type { ReadonlyDeep } from "type-fest";
import { recordAudit } from "../audit/auditLog.ts";
import { hashPassword, passwordProblem } from "../crypto/password.ts";
import type { SecretBox } from "../crypto/secretBox.ts";
import { matchTotp } from "../crypto/totp.ts";
import type { Db } from "../db/db.ts";
import { isUniqueViolation } from "../db/errors.ts";
import {
  addGrant,
  endAdminSessions,
  findServerUserByUsername,
  getBootstrapAdmin,
  getServerUser,
  insertServerUser,
  type ServerUser,
  setPasswordHash,
  setTotp,
} from "../serverUsers/serverUserRepository.ts";

/** A bootstrap step that cannot go ahead, with a message for the person at the terminal. */
export class BootstrapError extends Error {
  /**
   * `wrong_code` when only the TOTP code was wrong, so the wizard can ask for another; `exists`
   * when the server has a bootstrap admin already (another instance may have just made it).
   */
  readonly reason: "wrong_code" | "exists" | "refused";

  constructor(message: string, reason: "wrong_code" | "exists" | "refused" = "refused") {
    super(message);
    this.name = "BootstrapError";
    this.reason = reason;
  }
}

export type BootstrapDeps = {
  db: Db;
  box: SecretBox;
  now?: () => number;
  /** Cheaper argon2id settings for tests. */
  passwordParams?: Argon2idParams;
};

/** A password, and a TOTP secret proven by a code the person's authenticator app made. */
export type Credentials = {
  password: string;
  totp_secret: string;
  totp_code: string;
};

/** Checks the password and the code, returning the password hash and the code's step. */
async function checkCredentials(
  deps: ReadonlyDeep<BootstrapDeps>,
  credentials: ReadonlyDeep<Credentials>,
  now: number,
): Promise<{ hash: string; step: number }> {
  const problem = passwordProblem(credentials.password);
  if (problem !== undefined) throw new BootstrapError(problem);
  const step = matchTotp(credentials.totp_secret, credentials.totp_code, now);
  if (step === undefined) {
    throw new BootstrapError(
      "That code is not right. Check the authenticator app's clock.",
      "wrong_code",
    );
  }
  const hash = await hashPassword(credentials.password, deps.passwordParams);
  return { hash, step };
}

/** Why a bootstrap admin username cannot be used, or `undefined` when it can. */
export function bootstrapUsernameProblem(username: string): string | undefined {
  const parsed = Username.type(username);
  return parsed instanceof type.errors ? `A username is ${parsed.summary}` : undefined;
}

/** Servers creating the bootstrap admin at the same time wait on this lock, one after another. */
const BOOTSTRAP_LOCK = 0x63686567;
const ALREADY_BOOTSTRAPPED = "This server already has a bootstrap admin.";

/**
 * The refusal an insert should have met at its checks, when another writer got there between the
 * checks and the insert (a server user made from the console takes no lock).
 */
function lostRace(error: unknown, username: string): BootstrapError | undefined {
  if (isUniqueViolation(error, "server_users_one_bootstrap")) {
    return new BootstrapError(ALREADY_BOOTSTRAPPED, "exists");
  }
  if (isUniqueViolation(error, "server_users_username_key")) {
    return new BootstrapError(`The username ${username} is taken.`);
  }
  return undefined;
}

/**
 * Creates the bootstrap admin: a server user with `owner/*` that the console can never delete,
 * demote or disable. Refuses when one exists already, also when another instance made it at the
 * same moment (`reason: "exists"`).
 */
export async function createBootstrapAdmin(
  deps: ReadonlyDeep<BootstrapDeps>,
  credentials: ReadonlyDeep<Credentials & { username: string }>,
): Promise<ServerUser> {
  const now = (deps.now ?? Date.now)();
  const username = Username.type(credentials.username);
  if (username instanceof type.errors) {
    throw new BootstrapError(`A username is ${username.summary}`);
  }
  const { hash, step } = await checkCredentials(deps, credentials, now);
  return deps.db.transaction(async (tx) => {
    // Each statement after the lock sees what the instance before it committed
    await tx.query("SELECT pg_advisory_xact_lock($1)", [BOOTSTRAP_LOCK]);
    if ((await getBootstrapAdmin(tx)) !== undefined) {
      throw new BootstrapError(ALREADY_BOOTSTRAPPED, "exists");
    }
    if ((await findServerUserByUsername(tx, username)) !== undefined) {
      throw new BootstrapError(`The username ${username} is taken.`);
    }
    const admin = await insertServerUser(
      tx,
      {
        username,
        password_hash: hash,
        totp_secret_enc: deps.box.seal(credentials.totp_secret),
        totp_confirmed_at: now,
        totp_last_step: step,
        is_bootstrap: true,
      },
      now,
    ).catch((error: unknown) => {
      throw lostRace(error, username) ?? error;
    });
    await addGrant(tx, admin.id, { role: "owner", scope: { kind: "global" } }, undefined, now);
    await recordAudit(
      tx,
      {
        action: "bootstrap_created",
        target_kind: "server_user",
        target_id: admin.id,
        detail: { username },
      },
      now,
    );
    return admin;
  });
}

/**
 * Gives the bootstrap admin a new password and TOTP secret (from the CLI only) and logs it out of
 * the console everywhere.
 */
export async function resetBootstrapAdmin(
  deps: ReadonlyDeep<BootstrapDeps>,
  credentials: ReadonlyDeep<Credentials>,
): Promise<ServerUser> {
  const now = (deps.now ?? Date.now)();
  const { hash, step } = await checkCredentials(deps, credentials, now);
  return deps.db.transaction(async (tx) => {
    const admin = await getBootstrapAdmin(tx);
    if (admin === undefined) {
      throw new BootstrapError("This server has no bootstrap admin yet. Run admin:setup.");
    }
    await setPasswordHash(tx, admin.id, hash);
    await setTotp(tx, admin.id, deps.box.seal(credentials.totp_secret), now, step);
    await endAdminSessions(tx, admin.id);
    await recordAudit(
      tx,
      { action: "bootstrap_reset", target_kind: "server_user", target_id: admin.id },
      now,
    );
    const reset = await getServerUser(tx, admin.id);
    if (reset === undefined) throw new Error("The bootstrap admin vanished while being reset");
    return reset;
  });
}

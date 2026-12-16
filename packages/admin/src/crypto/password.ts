import { argon2idAsync } from "@noble/hashes/argon2.js";
import { randomBytes } from "@noble/hashes/utils.js";
import { type Argon2idParams, toBase64NoPad, verifyShortPassword } from "@recipe-book/shared";

/** OWASP's minimum argon2id configuration (19 MiB, 2 passes, 1 lane). */
export const PASSWORD_PARAMS = { m: 19456, t: 2, p: 1 } as const satisfies Argon2idParams;

/** Admin passwords guard every account on the server, so they are long. */
export const PASSWORD_MIN_LENGTH = 12;
export const PASSWORD_MAX_LENGTH = 128;

const SALT_BYTES = 16;
const HASH_BYTES = 32;

/** Why a password cannot be used, or `undefined` when it can. */
export function passwordProblem(password: string): string | undefined {
  const length = [...password].length;
  if (length < PASSWORD_MIN_LENGTH) return `Use at least ${PASSWORD_MIN_LENGTH} characters.`;
  if (length > PASSWORD_MAX_LENGTH) return `Use at most ${PASSWORD_MAX_LENGTH} characters.`;
  return undefined;
}

/**
 * Hashes an admin password with argon2id and a fresh salt, as a PHC string (the same format as a
 * book user's short password, so one verifier reads both). `params` lets tests use a cheap cost.
 */
export async function hashPassword(
  password: string,
  params: Argon2idParams = PASSWORD_PARAMS,
): Promise<string> {
  const problem = passwordProblem(password);
  if (problem !== undefined) throw new Error(problem);
  const salt = randomBytes(SALT_BYTES);
  const hash = await argon2idAsync(password.normalize("NFKC"), salt, {
    ...params,
    dkLen: HASH_BYTES,
  });
  return `$argon2id$v=19$m=${params.m},t=${params.t},p=${params.p}$${toBase64NoPad(salt)}$${toBase64NoPad(hash)}`;
}

/** Whether `password` matches a PHC string from {@link hashPassword}. `false` for a malformed one. */
export function verifyPassword(password: string, stored: string): Promise<boolean> {
  return verifyShortPassword(password, stored);
}

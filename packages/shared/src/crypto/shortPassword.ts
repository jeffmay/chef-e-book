import { argon2idAsync } from "@noble/hashes/argon2.js";
import { randomBytes } from "@noble/hashes/utils.js";
import { equalBytes } from "@noble/post-quantum/utils.js";
import { type } from "arktype";
import { Companion } from "../types/companion.ts";
import { fromBase64NoPad, toBase64NoPad } from "./base64.ts";

export type Argon2idParams = {
  /** Memory in KiB. */
  m: number;
  /** Passes. */
  t: number;
  /** Lanes. */
  p: number;
};

/** OWASP's minimum argon2id configuration (19 MiB, 2 passes, 1 lane). */
export const SHORT_PASSWORD_PARAMS = { m: 19456, t: 2, p: 1 } as const satisfies Argon2idParams;

const SALT_BYTES = 16;
const HASH_BYTES = 32;
const ARGON2_VERSION = 19;

/** The shortest short password allowed. Short, because it is typed with a stylus on a tablet. */
export const SHORT_PASSWORD_MIN_LENGTH = 4;
export const SHORT_PASSWORD_MAX_LENGTH = 64;

const PHC_PATTERN =
  /^\$argon2id\$v=19\$m=(\d{1,7}),t=(\d{1,3}),p=(\d{1,3})\$([A-Za-z0-9+/]{11,})\$([A-Za-z0-9+/]{11,})$/;

/** An argon2id hash in PHC string format: `$argon2id$v=19$m=…,t=…,p=…$<salt>$<hash>`. */
export const ShortPasswordHash = Companion(
  "ShortPasswordHash",
  type(PHC_PATTERN).brand("ShortPasswordHash"),
);
export type ShortPasswordHash = typeof ShortPasswordHash.type.infer;

/** Why a short password cannot be used, or `undefined` when it can. */
export function shortPasswordProblem(password: string): string | undefined {
  const length = [...password].length;
  if (length < SHORT_PASSWORD_MIN_LENGTH) {
    return `Use at least ${SHORT_PASSWORD_MIN_LENGTH} characters.`;
  }
  if (length > SHORT_PASSWORD_MAX_LENGTH) {
    return `Use at most ${SHORT_PASSWORD_MAX_LENGTH} characters.`;
  }
  return undefined;
}

function normalize(password: string): string {
  return password.normalize("NFKC");
}

/**
 * Hashes a short password with argon2id and a fresh salt. Async and yielding, because pure-JS
 * argon2 at 19 MiB takes a noticeable moment on a tablet and must not freeze the page.
 *
 * `params` exists so tests can use a cheap configuration; production code should take the default.
 */
export type ShortPasswordOptions = {
  /** Cost settings; defaults to {@link SHORT_PASSWORD_PARAMS}. Tests pass cheaper ones. */
  params?: Argon2idParams;
  /**
   * Stops the work (which takes seconds on a slow tablet) when the user leaves: the promise then
   * rejects with the signal's reason.
   */
  signal?: AbortSignal;
};

/** Runs argon2id, checking `signal` before it starts and as it progresses. */
function argon2id(
  password: string,
  salt: Uint8Array,
  params: Argon2idParams & { dkLen: number },
  signal: AbortSignal | undefined,
): Promise<Uint8Array> {
  if (signal === undefined) return argon2idAsync(password, salt, params);
  signal.throwIfAborted();
  return argon2idAsync(password, salt, { ...params, onProgress: () => signal.throwIfAborted() });
}

export async function hashShortPassword(
  password: string,
  options: ShortPasswordOptions = {},
): Promise<ShortPasswordHash> {
  const params = options.params ?? SHORT_PASSWORD_PARAMS;
  const problem = shortPasswordProblem(password);
  if (problem !== undefined) throw new Error(problem);
  const salt = randomBytes(SALT_BYTES);
  const hash = await argon2id(
    normalize(password),
    salt,
    { ...params, dkLen: HASH_BYTES },
    options.signal,
  );
  return ShortPasswordHash.type.assert(
    `$argon2id$v=${ARGON2_VERSION}$m=${params.m},t=${params.t},p=${params.p}$${toBase64NoPad(salt)}$${toBase64NoPad(hash)}`,
  );
}

/**
 * Whether `password` matches `stored`. The parameters come from the stored string, so hashes made
 * with older settings keep working. Returns `false` for a malformed hash; rejects only when `signal`
 * aborts.
 */
export async function verifyShortPassword(
  password: string,
  stored: string,
  signal?: AbortSignal,
): Promise<boolean> {
  const match = PHC_PATTERN.exec(stored);
  if (match === null) return false;
  const [, m, t, p, saltText, hashText] = match;
  if (
    m === undefined ||
    t === undefined ||
    p === undefined ||
    saltText === undefined ||
    hashText === undefined
  ) {
    return false;
  }
  try {
    const salt = fromBase64NoPad(saltText);
    const expected = fromBase64NoPad(hashText);
    const actual = await argon2id(
      normalize(password),
      salt,
      { m: Number(m), t: Number(t), p: Number(p), dkLen: expected.length },
      signal,
    );
    return equalBytes(actual, expected);
  } catch (error) {
    if (signal?.aborted === true) throw error;
    return false;
  }
}

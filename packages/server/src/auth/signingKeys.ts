import { sha256 } from "@noble/hashes/sha2.js";
import { randomBytes } from "@noble/hashes/utils.js";
import { ml_dsa65 } from "@noble/post-quantum/ml-dsa.js";
import { Base64Url, Companion, fromBase64Url, toBase64Url } from "@recipe-book/shared";
import { type } from "arktype";
import type { DocumentStore } from "../storage/types.ts";

/**
 * Tokens are signed with ML-DSA-65 (FIPS 204, NIST category 3). Tokens live for an hour, so the
 * long-term strength of ML-DSA-87 (used for device keys) buys nothing here, and its signature would
 * make every request a kilobyte and a half heavier.
 */
export const TOKEN_ALGORITHM = "ML-DSA-65" as const;

const STORE_KEY = "token-signing-keys";
const SEED_BYTES = 32;
const DAY_MS = 24 * 60 * 60 * 1000;

export type SigningKey = {
  kid: string;
  secret_key: Uint8Array;
  public_key: Uint8Array;
  created_at: number;
};

/** A public key in JWK form, as draft-ietf-cose-dilithium defines it for ML-DSA (`kty: "AKP"`). */
export type MlDsaPublicJwk = {
  kty: "AKP";
  alg: typeof TOKEN_ALGORITHM;
  use: "sig";
  kid: string;
  pub: string;
};

const StoredSigningKeys = Companion(
  "StoredSigningKeys",
  type({
    keys: type({
      kid: "string > 0",
      seed: Base64Url.type.narrow(
        (s, ctx) =>
          fromBase64Url(s).length === SEED_BYTES || ctx.mustBe(`a ${SEED_BYTES}-byte seed`),
      ),
      created_at: "number.epoch",
    }).array(),
  }),
);
type StoredSigningKeys = typeof StoredSigningKeys.type.infer;

function keyFromSeed(seed: Uint8Array, createdAt: number): SigningKey {
  const { secretKey, publicKey } = ml_dsa65.keygen(seed);
  return {
    // The key's own fingerprint, so the same key always has the same id.
    kid: toBase64Url(sha256(publicKey)).slice(0, 16),
    secret_key: secretKey,
    public_key: publicKey,
    created_at: createdAt,
  };
}

/**
 * The keys this server signs and checks tokens with. The newest signs; older ones stay to check
 * tokens they signed until those expire.
 */
export class SigningKeyRing {
  readonly keys: readonly SigningKey[];

  constructor(keys: readonly SigningKey[]) {
    if (keys.length === 0) throw new Error("A signing key ring needs at least one key");
    this.keys = [...keys].sort((a, b) => b.created_at - a.created_at);
  }

  /** The key new tokens are signed with. */
  current(): SigningKey {
    const [newest] = this.keys;
    if (newest === undefined) throw new Error("A signing key ring needs at least one key");
    return newest;
  }

  find(kid: string): SigningKey | undefined {
    return this.keys.find((k) => k.kid === kid);
  }

  /** The public keys, for `/.well-known/jwks.json`. */
  jwks(): { keys: MlDsaPublicJwk[] } {
    return {
      keys: this.keys.map((k) => ({
        kty: "AKP",
        alg: TOKEN_ALGORITHM,
        use: "sig",
        kid: k.kid,
        pub: toBase64Url(k.public_key),
      })),
    };
  }

  /**
   * A ring of one freshly generated key that is never stored, so the tokens it signs stop being
   * accepted when the process ends. The server loads its keys with `loadSigningKeys`; tests use this.
   */
  static generate(now = Date.now()): SigningKeyRing {
    return new SigningKeyRing([keyFromSeed(randomBytes(SEED_BYTES), now)]);
  }
}

export type SigningKeyOptions = {
  now?: number;
  /** A key older than this stops signing and a new one is made. */
  rotate_after_ms: number;
  /** A retired key is kept this long to check the tokens it signed (the longest token lifetime). */
  retain_after_rotation_ms: number;
};

async function readStored(store: DocumentStore): Promise<StoredSigningKeys> {
  const bytes = await store.load(STORE_KEY);
  if (bytes === null) return { keys: [] };
  // Never replace keys that cannot be read: tokens they signed would silently stop working.
  let json: unknown;
  try {
    json = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch (error) {
    throw new Error("The stored token signing keys are invalid: not UTF-8 JSON", { cause: error });
  }
  const parsed = StoredSigningKeys.type(json);
  if (parsed instanceof type.errors) {
    throw new Error(`The stored token signing keys are invalid: ${parsed.summary}`);
  }
  return parsed;
}

/**
 * Loads the signing keys, making the first one on a new server and rotating when the newest is
 * older than `rotate_after_ms`. Keys whose tokens can no longer be valid are dropped.
 *
 * The seeds are secrets: whoever reads the key store can mint tokens for any user.
 */
export async function loadSigningKeys(
  store: DocumentStore,
  options: SigningKeyOptions,
): Promise<SigningKeyRing> {
  const now = options.now ?? Date.now();
  const stored = await readStored(store);
  let keys = stored.keys;
  let changed = false;

  const newest = keys.reduce((max, k) => Math.max(max, k.created_at), -Infinity);
  if (keys.length === 0 || now - newest >= options.rotate_after_ms) {
    const seed = randomBytes(SEED_BYTES);
    keys = [...keys, { kid: keyFromSeed(seed, now).kid, seed: toBase64Url(seed), created_at: now }];
    changed = true;
  }

  // A key retired at time R (when the next key was made) can be dropped once R + retain has passed.
  const sorted = [...keys].sort((a, b) => a.created_at - b.created_at);
  const kept = sorted.filter((k, i) => {
    const successor = sorted[i + 1];
    return successor === undefined || now - successor.created_at < options.retain_after_rotation_ms;
  });
  if (kept.length !== keys.length) changed = true;

  if (changed) {
    await store.save(STORE_KEY, new TextEncoder().encode(JSON.stringify({ keys: kept })));
  }
  return new SigningKeyRing(kept.map((k) => keyFromSeed(fromBase64Url(k.seed), k.created_at)));
}

/** Rotation settings from the server configuration. */
export function signingKeyOptions(
  rotationDays: number,
  tokenTtlSeconds: number,
): SigningKeyOptions {
  return {
    rotate_after_ms: rotationDays * DAY_MS,
    retain_after_rotation_ms: tokenTtlSeconds * 1000 + DAY_MS,
  };
}

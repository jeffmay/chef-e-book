import { ml_dsa65 } from "@noble/post-quantum/ml-dsa.js";
import { Base64Url, Companion, fromBase64Url, toBase64Url } from "@recipe-book/shared";
import { type } from "arktype";
import type { DocumentStore } from "../storage/types.ts";

/**
 * Everything needed to CHECK an access token, and nothing that can make one: no seeds, no secret
 * keys, no key generation. The edge imports this file and never `signingKeys.ts`
 * (`edge/__tests__/createSyncApp.test.ts` checks that), so reading the edge's storage cannot mint
 * tokens.
 *
 * Tokens are signed with ML-DSA-65 (FIPS 204, NIST category 3). Tokens live for an hour, so the
 * long-term strength of ML-DSA-87 (used for device keys) buys nothing here, and its signature would
 * make every request a kilobyte and a half heavier.
 */
export const TOKEN_ALGORITHM = "ML-DSA-65" as const;

/** A public key in JWK form, as draft-ietf-cose-dilithium defines it for ML-DSA (`kty: "AKP"`). */
export type MlDsaPublicJwk = {
  kty: "AKP";
  alg: typeof TOKEN_ALGORITHM;
  use: "sig";
  kid: string;
  pub: string;
};

export type VerifyKey = {
  kid: string;
  public_key: Uint8Array;
  created_at: number;
};

/** The keys a server's tokens can be checked with, newest first. May be empty (nothing published). */
export class VerifyKeyRing {
  readonly keys: readonly VerifyKey[];

  constructor(keys: readonly VerifyKey[]) {
    this.keys = [...keys].sort((a, b) => b.created_at - a.created_at);
  }

  find(kid: string): VerifyKey | undefined {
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
}

/** Where the public keys are kept (in the `public_keys` store), apart from the seeds. */
export const PUBLIC_KEYS_STORE_KEY = "token-public-keys";

/** What the Node side publishes and the edge reads. Public keys are not secrets. */
export const StoredVerifyKeys = Companion(
  "StoredVerifyKeys",
  type({
    keys: type({
      kid: "string > 0",
      public_key: Base64Url.type.narrow(
        (s, ctx) =>
          fromBase64Url(s).length === ml_dsa65.lengths.publicKey ||
          ctx.mustBe(`a ${ml_dsa65.lengths.publicKey}-byte ML-DSA-65 public key`),
      ),
      created_at: "number.epoch",
    }).array(),
  }),
);
export type StoredVerifyKeys = typeof StoredVerifyKeys.type.infer;

/** Reads the published keys. Nothing published yet is an empty ring; unreadable keys throw. */
export async function readVerifyKeys(store: DocumentStore): Promise<VerifyKeyRing> {
  const bytes = await store.load(PUBLIC_KEYS_STORE_KEY);
  if (bytes === null) return new VerifyKeyRing([]);
  return ringOf(parseStoredVerifyKeys(bytes));
}

export function parseStoredVerifyKeys(bytes: Uint8Array): StoredVerifyKeys {
  let json: unknown;
  try {
    json = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch (error) {
    throw new Error("The published token public keys are invalid: not UTF-8 JSON", {
      cause: error,
    });
  }
  const parsed = StoredVerifyKeys.type(json);
  if (parsed instanceof type.errors) {
    throw new Error(`The published token public keys are invalid: ${parsed.summary}`);
  }
  return parsed;
}

function ringOf(stored: StoredVerifyKeys): VerifyKeyRing {
  return new VerifyKeyRing(
    stored.keys.map((k) => ({
      kid: k.kid,
      public_key: fromBase64Url(k.public_key),
      created_at: k.created_at,
    })),
  );
}

export type VerifyKeyReaderOptions = {
  now?: () => number;
  /** How long a read is used before the store is read again. */
  ttl_ms?: number;
  /** The soonest `reload` reads again, so tokens naming made-up keys cannot flood the store. */
  min_reload_ms?: number;
};

export type VerifyKeyReader = {
  /** The cached keys, read again once they are older than the TTL. */
  ring(): Promise<VerifyKeyRing>;
  /**
   * Reads the store now, for a token that names a key the cache lacks (a rotation since the last
   * read), unless it was read less than `min_reload_ms` ago, when it answers what it has.
   */
  reload(): Promise<VerifyKeyRing>;
};

export const DEFAULT_KEY_TTL_MS = 60_000;
export const DEFAULT_MIN_RELOAD_MS = 5_000;

/**
 * The edge's key source: read on use and cached per instance, instead of a timer, which an edge
 * function (no long-lived process) cannot run. A failed read keeps serving the cached keys, since
 * a token that was valid a minute ago is still valid; with nothing cached the failure is thrown.
 */
export function createVerifyKeyReader(
  store: DocumentStore,
  options: VerifyKeyReaderOptions = {},
): VerifyKeyReader {
  const now = options.now ?? Date.now;
  const ttl = options.ttl_ms ?? DEFAULT_KEY_TTL_MS;
  const minReload = options.min_reload_ms ?? DEFAULT_MIN_RELOAD_MS;
  let cached: { ring: VerifyKeyRing; read_at: number } | undefined;
  let inFlight: Promise<VerifyKeyRing> | undefined;

  function read(): Promise<VerifyKeyRing> {
    // Requests that arrive while a read is out share it
    inFlight ??= readVerifyKeys(store).then(
      (ring) => {
        cached = { ring, read_at: now() };
        inFlight = undefined;
        return ring;
      },
      (error: unknown) => {
        inFlight = undefined;
        if (cached === undefined) throw error;
        console.error("Could not read the token public keys; using the ones already read", error);
        // Try again after the minimum wait, not on every request
        cached = { ring: cached.ring, read_at: now() - ttl + minReload };
        return cached.ring;
      },
    );
    return inFlight;
  }

  return {
    async ring() {
      if (cached !== undefined && now() - cached.read_at < ttl) return cached.ring;
      return read();
    },
    async reload() {
      if (cached !== undefined && now() - cached.read_at < minReload) return cached.ring;
      return read();
    },
  };
}

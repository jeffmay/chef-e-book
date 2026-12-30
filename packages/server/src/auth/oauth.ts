import { randomBytes } from "@noble/hashes/utils.js";
import { Companion, pkceChallenge, toBase64Url, UserId } from "@recipe-book/shared";
import { type } from "arktype";
import type { DocumentStore } from "../storage/types.ts";
import { createMemoryCoordination } from "../coordination/coordination.ts";
import type { EphemeralStore } from "../coordination/ephemeralStore.ts";
import { jsonCodec, type Codec } from "../coordination/codec.ts";
import { hashedKey, saveJson } from "./storeKeys.ts";

const CODE_TTL_MS = 60_000;

/** What a client sends when it starts a login, so only it can redeem the code (RFC 7636). */
export const PkceRequest = Companion(
  "PkceRequest",
  type({
    client_id: "string > 0",
    code_challenge: /^[A-Za-z0-9_-]{43}$/,
    code_challenge_method: "'S256'",
  }),
);
export type PkceRequest = typeof PkceRequest.type.infer;

/** `code_verifier` as RFC 7636 §4.1 allows it: 43–128 unreserved characters. */
const CodeVerifier = type(/^[A-Za-z0-9._~-]{43,128}$/);

/** The S256 challenge for a verifier; the web app computes it with the same shared function. */
export { pkceChallenge };

const AuthorizationCode = Companion(
  "AuthorizationCode",
  type({ user_id: UserId.type, client_id: "string > 0", code_challenge: "string > 0" }),
);
type AuthorizationCode = typeof AuthorizationCode.type.infer;

/** How an authorization code is written to a shared store. */
export const AuthorizationCodeCodec: Codec<AuthorizationCode> = jsonCodec((value) => {
  const code = AuthorizationCode.type(value);
  return code instanceof type.errors ? undefined : code;
});

/** Single-use authorization codes, bound to the PKCE challenge of the login that earned them. */
export class AuthorizationCodes {
  private readonly codes: EphemeralStore<AuthorizationCode>;

  constructor(
    now?: () => number,
    codes: EphemeralStore<AuthorizationCode> = createMemoryCoordination(now).ephemeral(
      "auth-codes",
      AuthorizationCodeCodec,
    ),
  ) {
    this.codes = codes;
  }

  async issue(userId: UserId, pkce: PkceRequest): Promise<string> {
    const code = toBase64Url(randomBytes(32));
    await this.codes.put(
      code,
      { user_id: userId, client_id: pkce.client_id, code_challenge: pkce.code_challenge },
      CODE_TTL_MS,
    );
    return code;
  }

  /** The user a code was issued to, when the client and verifier match. The code is spent either way. */
  async redeem(code: string, clientId: string, verifier: string): Promise<UserId | undefined> {
    const entry = await this.codes.take(code);
    if (entry === undefined || entry.client_id !== clientId) return undefined;
    if (CodeVerifier(verifier) instanceof type.errors) return undefined;
    return pkceChallenge(verifier) === entry.code_challenge ? entry.user_id : undefined;
  }
}

const RefreshRecord = Companion(
  "RefreshRecord",
  type({ user_id: UserId.type, client_id: "string > 0", expires_at: "number.epoch" }),
);

/**
 * Long-lived, opaque refresh tokens. Only their SHA-256 is stored, and each is replaced every time
 * it is used, so a stolen copy stops working once the owner refreshes.
 *
 * Spending a token is a compare-and-swap, not a lock: the record is overwritten with a spent marker
 * only if it still has the version that was read, so of several requests (on any instances) racing
 * with one token exactly one wins and gets a new token.
 */
export class RefreshTokens {
  private readonly store: DocumentStore;
  private readonly ttlMs: number;
  private readonly now: () => number;

  constructor(store: DocumentStore, ttlMs: number, now: () => number = Date.now) {
    this.store = store;
    this.ttlMs = ttlMs;
    this.now = now;
  }

  async issue(userId: UserId, clientId: string): Promise<string> {
    const token = toBase64Url(randomBytes(32));
    await saveJson(this.store, hashedKey("refresh", token), {
      user_id: userId,
      client_id: clientId,
      expires_at: this.now() + this.ttlMs,
    });
    return token;
  }

  /** Spends a refresh token and returns a new one with its user, or `undefined` if it is not valid. */
  async rotate(
    token: string,
    clientId: string,
  ): Promise<{ user_id: UserId; token: string } | undefined> {
    const key = hashedKey("refresh", token);
    const found = await this.store.loadVersioned(key);
    if (found === null) return undefined;
    let stored: unknown;
    try {
      stored = JSON.parse(new TextDecoder().decode(found.data));
    } catch {
      return undefined;
    }
    const record = RefreshRecord.type(stored);
    if (record instanceof type.errors) return undefined;
    // Whoever replaces the record wins it; a request that lost, or came after, finds it spent
    const spent = new TextEncoder().encode(JSON.stringify({ spent_at: this.now() }));
    if (!(await this.store.saveIfVersion(key, spent, found.version))) return undefined;
    await this.store.delete(key);
    if (record.client_id !== clientId || record.expires_at <= this.now()) return undefined;
    return { user_id: record.user_id, token: await this.issue(record.user_id, clientId) };
  }

  async revoke(token: string): Promise<void> {
    await this.store.delete(hashedKey("refresh", token));
  }
}

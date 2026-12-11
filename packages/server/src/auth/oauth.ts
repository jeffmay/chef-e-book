import { sha256 } from "@noble/hashes/sha2.js";
import { randomBytes } from "@noble/hashes/utils.js";
import { Companion, toBase64Url, UserId } from "@recipe-book/shared";
import { type } from "arktype";
import type { DocumentStore } from "../storage/types.ts";
import { EphemeralStore } from "./ephemeral.ts";
import { KeyedMutex } from "./keyedMutex.ts";
import { hashedKey, loadJson, saveJson } from "./storeKeys.ts";

const CODE_TTL_MS = 60_000;
const encoder = new TextEncoder();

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

export function pkceChallenge(verifier: string): string {
  return toBase64Url(sha256(encoder.encode(verifier)));
}

type AuthorizationCode = { user_id: UserId; client_id: string; code_challenge: string };

/** Single-use authorization codes, bound to the PKCE challenge of the login that earned them. */
export class AuthorizationCodes {
  private readonly codes: EphemeralStore<AuthorizationCode>;

  constructor(now?: () => number) {
    this.codes = new EphemeralStore(now);
  }

  issue(userId: UserId, pkce: PkceRequest): string {
    const code = toBase64Url(randomBytes(32));
    this.codes.put(
      code,
      { user_id: userId, client_id: pkce.client_id, code_challenge: pkce.code_challenge },
      CODE_TTL_MS,
    );
    return code;
  }

  /** The user a code was issued to, when the client and verifier match. The code is spent either way. */
  redeem(code: string, clientId: string, verifier: string): UserId | undefined {
    const entry = this.codes.take(code);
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
 */
export class RefreshTokens {
  private readonly store: DocumentStore;
  private readonly ttlMs: number;
  private readonly now: () => number;
  private readonly locks = new KeyedMutex();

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
    // One at a time per token, so two requests racing with the same token cannot both spend it.
    return this.locks.run(key, async () => {
      const record = RefreshRecord.type(await loadJson(this.store, key));
      if (record instanceof type.errors) return undefined;
      await this.store.delete(key);
      if (record.client_id !== clientId || record.expires_at <= this.now()) return undefined;
      return { user_id: record.user_id, token: await this.issue(record.user_id, clientId) };
    });
  }

  async revoke(token: string): Promise<void> {
    await this.store.delete(hashedKey("refresh", token));
  }
}

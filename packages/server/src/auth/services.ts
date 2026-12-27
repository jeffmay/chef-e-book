import { type AdminHooks, NO_ADMIN_HOOKS } from "@recipe-book/admin";
import {
  Companion,
  fromBase64Url,
  Passkey,
  toBase64Url,
  UserId,
  type ServerUrl,
} from "@recipe-book/shared";
import { type } from "arktype";
import type { ServerConfig } from "../config.ts";
import { parseCorsOrigins } from "../middleware/cors.ts";
import type { DocumentStore } from "../storage/types.ts";
import type { CookieSettings } from "./cookies.ts";
import { DeviceRequestStore } from "./deviceRequests.ts";
import { jsonCodec, type Codec } from "../coordination/codec.ts";
import { createMemoryCoordination, type Coordination } from "../coordination/coordination.ts";
import type { EphemeralStore } from "../coordination/ephemeralStore.ts";
import { AuthorizationCodeCodec, AuthorizationCodes, PkceRequest, RefreshTokens } from "./oauth.ts";
import type { RelyingParty } from "./passkeys.ts";
import type { SigningKeyRing } from "./signingKeys.ts";
import { UserRepository } from "./userRepository.ts";

const DAY_MS = 24 * 60 * 60 * 1000;

/** A join in progress: the user document sent with it, and the passkey once it is verified. */
export type PendingRegistration = {
  user_id: UserId;
  /** The user document as the client sent it (with this server linked and a username). */
  state: Uint8Array;
  challenge: string;
  pkce: PkceRequest;
  /** Whether the user was logged in when they started (adding a passkey to a known user). */
  existing_user: boolean;
  verified?: { passkey: Passkey; counter: number };
};

/** `PendingRegistration` as a shared store keeps it: the document's bytes are base64url text. */
const StoredRegistration = Companion(
  "StoredRegistration",
  type({
    user_id: UserId.type,
    state: "string",
    challenge: "string > 0",
    pkce: PkceRequest.type,
    existing_user: "boolean",
    "verified?": { passkey: Passkey.type, counter: "number.integer >= 0" },
  }),
);

export const PendingRegistrationCodec: Codec<PendingRegistration> = (() => {
  const json = jsonCodec((value) => {
    const stored = StoredRegistration.type(value);
    if (stored instanceof type.errors) return undefined;
    try {
      return { ...stored, state: fromBase64Url(stored.state) };
    } catch {
      return undefined;
    }
  });
  return {
    encode: (value) => JSON.stringify({ ...value, state: toBase64Url(value.state) }),
    decode: json.decode,
  };
})();

const LoginChallenge = Companion("LoginChallenge", type({ challenge: "string > 0" }));

/** A login in progress, as a shared store keeps it. */
export const LoginChallengeCodec: Codec<{ challenge: string }> = jsonCodec((value) => {
  const stored = LoginChallenge.type(value);
  return stored instanceof type.errors ? undefined : stored;
});

/** Everything the authentication routes share. Built once per server (or per test). */
export type AuthServices = {
  issuer: ServerUrl;
  client_id: string;
  access_ttl_seconds: number;
  refresh_ttl_ms: number;
  rp: RelyingParty;
  cookies: CookieSettings;
  allowed_origins: string[];
  ring: () => SigningKeyRing;
  users: UserRepository;
  codes: AuthorizationCodes;
  refresh: RefreshTokens;
  registrations: EphemeralStore<PendingRegistration>;
  logins: EphemeralStore<{ challenge: string }>;
  /** Locks, single-use values and attempt limits, shared by every instance of the server. */
  coordination: Coordination;
  /** New devices waiting for one already on the account to approve them. */
  device_requests: DeviceRequestStore;
  /** Tells the admin database about the book users this server sees. */
  admin_hooks: AdminHooks;
  now: () => number;
};

export type AuthStores = { users: DocumentStore; auth_state: DocumentStore };

export function createAuthServices(
  config: ServerConfig,
  stores: AuthStores,
  ring: () => SigningKeyRing,
  now: () => number = Date.now,
  adminHooks: AdminHooks = NO_ADMIN_HOOKS,
  coordination: Coordination = createMemoryCoordination(now),
): AuthServices {
  const origins = parseCorsOrigins(config.CORS_ORIGINS);
  const refreshTtlMs = config.REFRESH_TOKEN_TTL_DAYS * DAY_MS;
  return {
    issuer: config.PUBLIC_URL,
    client_id: config.OAUTH_CLIENT_ID,
    access_ttl_seconds: config.ACCESS_TOKEN_TTL_SECONDS,
    refresh_ttl_ms: refreshTtlMs,
    rp: { id: config.WEBAUTHN_RP_ID, name: config.WEBAUTHN_RP_NAME, origins },
    // Always `Secure`: browsers accept it from http://localhost, and anywhere else needs https.
    cookies: { same_site: config.COOKIE_SAME_SITE, secure: true },
    allowed_origins: origins,
    ring,
    users: new UserRepository(
      stores.users,
      stores.auth_state,
      config.PUBLIC_URL,
      now,
      coordination.locks("users"),
    ),
    codes: new AuthorizationCodes(
      now,
      coordination.ephemeral("auth-codes", AuthorizationCodeCodec),
    ),
    refresh: new RefreshTokens(
      stores.auth_state,
      refreshTtlMs,
      now,
      coordination.locks("refresh-tokens"),
    ),
    registrations: coordination.ephemeral("registrations", PendingRegistrationCodec),
    logins: coordination.ephemeral("logins", LoginChallengeCodec),
    device_requests: new DeviceRequestStore(
      stores.auth_state,
      now,
      coordination.locks("device-requests"),
    ),
    admin_hooks: adminHooks,
    coordination,
    now,
  };
}

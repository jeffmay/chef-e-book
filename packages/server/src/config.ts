import { DatabaseUrl, DEFAULT_TRUST_PROXY, TrustProxy } from "@recipe-book/admin";
import { AiEngine, EnumCompanion, ServerUrl } from "@recipe-book/shared";
import { type } from "arktype";

export const StorageEngine = EnumCompanion("StorageEngine", [
  "local-memory",
  "local-file",
  "netlify-blobs",
]);
export type StorageEngine = typeof StorageEngine.type.infer;

const Port = type("string.integer.parse").to("0 <= number.integer <= 65535");
const PositiveInteger = type("string.integer.parse").to("number.integer >= 1");
const Flag = type("'true' | 'false'").pipe((value) => value === "true");

export const ServerConfig = type({
  PORT: Port.default("3001"),
  STORAGE_ENGINE: StorageEngine.type.default("local-file"),
  "NETLIFY_PROJECT_ID?": "string",
  AI_ENGINE: AiEngine.type.default("ollama"),
  OLLAMA_URL: type("string.url").default("http://localhost:11434"),
  OLLAMA_MODEL: type("string > 0").default("gemma4"),
  AI_TIMEOUT_MS: PositiveInteger.default("30000"),
  AI_MAX_CONCURRENCY: PositiveInteger.default("1"),
  /** Comma-separated origins of the web app, allowed to call the server from a browser. */
  CORS_ORIGINS: type("string").default("http://localhost:5173"),
  /**
   * The address clients reach this server at. It names the server in the tokens it issues (`iss`
   * and `aud`) and in the access lists it mirrors into books, so it must not change once in use.
   */
  PUBLIC_URL: ServerUrl.type.default("http://localhost:3001"),
  /** How long an access token is valid, in seconds. */
  ACCESS_TOKEN_TTL_SECONDS: PositiveInteger.default("3600"),
  /** How many days a token signing key signs new tokens before a new key replaces it. */
  TOKEN_KEY_ROTATION_DAYS: PositiveInteger.default("90"),
  /** How many days a refresh token lasts (each use replaces it with a new one). */
  REFRESH_TOKEN_TTL_DAYS: PositiveInteger.default("30"),
  /**
   * The web app's domain, which passkeys are bound to (WebAuthn relying party id). Ceremonies must
   * come from one of `CORS_ORIGINS`, whose hosts must be this domain or under it.
   */
  WEBAUTHN_RP_ID: type("string > 0").default("localhost"),
  /** The name a passkey prompt shows. */
  WEBAUTHN_RP_NAME: type("string > 0").default("Recipe Book"),
  /** The OAuth client id of the web app, the only client this server serves. */
  OAUTH_CLIENT_ID: type("string > 0").default("chefe-web"),
  /**
   * `SameSite` of the token cookies. `lax` works when the web app and the server share a site
   * (localhost:5173 and localhost:3001 do); use `none` when they are on different sites.
   */
  COOKIE_SAME_SITE: type("'lax' | 'strict' | 'none'").default("lax"),
  /**
   * The admin database (server users, grants, groups, licenses, AI jobs): a `postgres://` URL
   * (Postgres 15 or later), `pglite://<folder>` for PGlite in a local folder, or `memory://`.
   */
  DATABASE_URL: DatabaseUrl.type.default("pglite://./data/admin-db"),
  /** The port the admin console listens on, beside the sync server's `PORT`. */
  ADMIN_PORT: Port.default("3002"),
  /**
   * The address admins reach the console at. It names the server in authenticator apps and in the
   * links the console makes, and is the only origin the console accepts changes from.
   */
  ADMIN_PUBLIC_URL: ServerUrl.type.default("http://localhost:3002"),
  /**
   * The proxies in front of the console whose `X-Forwarded-For` names the visitor: comma-separated
   * `loopback`, `linklocal`, `uniquelocal`, addresses and subnets (`10.0.0.0/8`). Logins are locked
   * after too many failures from one address, so behind a proxy not listed here every admin shares
   * the proxy's address, and one person guessing can lock out everyone.
   */
  ADMIN_TRUST_PROXY: TrustProxy.type.default(DEFAULT_TRUST_PROXY),
  /**
   * How verification codes for email addresses and phone numbers are sent. `console` (the only
   * choice for now) prints them to the server log, for an admin to read out.
   */
  CONTACT_DELIVERY: type("'console'").default("console"),
  /** Also append each verification code to this file as one JSON line (end-to-end tests read it). */
  "CONTACT_OUTBOX_FILE?": "string > 0",
  /** Whether Server AI needs a logged-in book user with a running license. */
  AI_REQUIRE_LICENSE: Flag.default("true"),
  /** Days to keep AI job prompts and answers before they are cleared (usage counts are kept). */
  AI_JOB_RETENTION_DAYS: PositiveInteger.default("30"),
});
export type ServerConfig = typeof ServerConfig.infer;

/** Reads the server's settings from environment variables, throwing if one is invalid. */
export function parseServerConfig(env: Readonly<Record<string, string | undefined>>): ServerConfig {
  return ServerConfig.assert(env);
}

export default parseServerConfig(process.env);

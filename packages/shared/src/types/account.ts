import { type } from "arktype";
import { Base64Url } from "../crypto/base64.ts";
import { DEVICE_KEY_ALGORITHM } from "../crypto/deviceKeys.ts";
import type { ShortPasswordHash } from "../crypto/shortPassword.ts";
import { Companion } from "./companion.ts";
import { EnumCompanion } from "./enums.ts";
import { IdCompanion } from "./ids.ts";
import type { UserId } from "./recipeBook.ts";
import { RecipeBookId } from "./recipeBook.ts";

/** One device (a browser profile on a tablet, a laptop) that a user has used. */
export const DeviceId = IdCompanion("DeviceId", 12);
export type DeviceId = typeof DeviceId.type.infer;

/**
 * Normalizes a sync server's address to `origin + path` with no trailing slash, so the same server
 * is always written the same way. Returns `undefined` for anything that is not a plain http(s) URL.
 */
export function normalizeServerUrl(text: string): string | undefined {
  let url: URL;
  try {
    url = new URL(text.trim());
  } catch {
    return undefined;
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return undefined;
  if (url.username !== "" || url.password !== "" || url.search !== "" || url.hash !== "") {
    return undefined;
  }
  return url.origin + url.pathname.replace(/\/+$/, "");
}

/** A sync server's address, normalized by {@link normalizeServerUrl}. */
export const ServerUrl = Companion(
  "ServerUrl",
  type("string")
    .narrow(
      (s, ctx) =>
        normalizeServerUrl(s) !== undefined ||
        ctx.mustBe("an http(s) URL without credentials, query or fragment"),
    )
    .pipe((s) => normalizeServerUrl(s) ?? s)
    .brand("ServerUrl"),
);
export type ServerUrl = typeof ServerUrl.type.infer;

/**
 * The name a user goes by on servers: 3–32 of `a-z 0-9 _ . -`, starting with a letter or digit.
 * Input is trimmed, NFKC-normalized and lowercased, so "Jeff.May" and "jeff.may" are one name.
 */
export const Username = Companion(
  "Username",
  type("string")
    .pipe((s) => s.trim().normalize("NFKC").toLowerCase())
    .to(type(/^[a-z0-9][a-z0-9_.-]{2,31}$/).describe("3 to 32 of a-z, 0-9, _ . or -"))
    .brand("Username"),
);
export type Username = typeof Username.type.infer;

/** A device allowed to sign changes to the account, and the public key it signs with. */
export const DeviceKey = Companion(
  "DeviceKey",
  type({
    device_id: DeviceId.type,
    name: "string > 0",
    algorithm: type.unit(DEVICE_KEY_ALGORITHM),
    public_key: Base64Url.type,
    added_at: "number.epoch",
  }),
);
export type DeviceKey = typeof DeviceKey.type.infer;

/**
 * A WebAuthn credential (passkey) the user logs in to servers with. The server keeps the signature
 * counter itself, since each server sees a different number of logins.
 */
export const Passkey = Companion(
  "Passkey",
  type({
    credential_id: Base64Url.type,
    /** The COSE-encoded public key, base64url. */
    public_key: Base64Url.type,
    /** The COSE algorithm identifier (-7 ES256, -8 EdDSA, -257 RS256). */
    algorithm: "number.integer",
    /** The WebAuthn relying party id the credential is scoped to (the web app's domain). */
    rp_id: "string > 0",
    name: "string > 0",
    "transports?": "string[]",
    added_at: "number.epoch",
  }),
);
export type Passkey = typeof Passkey.type.infer;

/**
 * A user, as derived from their signed account log (`replayAccountLog`). Never stored as is.
 */
export type UserAccount = {
  id: UserId;
  name: string;
  created_at: number;
  updated_at: number;
  /** The devices allowed to sign account changes, oldest first. */
  devices: DeviceKey[];
  /** The ids of `devices`, in the same order: a convenience copy, not a history of removed devices. */
  known_device_ids: DeviceId[];
  short_password_hash?: ShortPasswordHash;
  /** Required before the user can link a server. */
  username?: Username;
  servers: ServerUrl[];
  passkeys: Passkey[];
};

/** What a user was doing when a server refused or could not take an update. */
export const SyncOperation = EnumCompanion("SyncOperation", [
  "link_server",
  "sync_user",
  "sync_book",
  "register_passkey",
  "request_access",
]);
export type SyncOperation = typeof SyncOperation.type.infer;

/**
 * An update that could not be made on one of the user's servers. Stored on the user document so it
 * shows on every device synced with any of the user's servers, until a client clears it.
 */
export const SyncFailure = Companion(
  "SyncFailure",
  type({
    failure_id: "string > 0",
    server: ServerUrl.type,
    operation: SyncOperation.type,
    message: "string > 0",
    failed_at: "number.epoch",
    "book_id?": RecipeBookId.type,
    "entry_ids?": "string[]",
  }),
);
export type SyncFailure = typeof SyncFailure.type.infer;

import { sha256 } from "@noble/hashes/sha2.js";
import { type } from "arktype";
import type { ReadonlyDeep } from "type-fest";
import { Base64Url, toBase64Url } from "../crypto/base64.ts";
import { signWithDeviceKey, verifyDeviceSignature } from "../crypto/deviceKeys.ts";
import { ShortPasswordHash } from "../crypto/shortPassword.ts";
import { DeviceId, DeviceKey, Passkey, ServerUrl, Username } from "../types/account.ts";
import { Companion } from "../types/companion.ts";
import { UserId } from "../types/recipeBook.ts";

/** The FIPS 204 context every account entry is signed in. */
export const ACCOUNT_ENTRY_CONTEXT = "chefe-account-entry-v1";
export const ACCOUNT_ENTRY_FORMAT = "chefe_account_entry";
export const ACCOUNT_ENTRY_VERSION = 1;

const UserName = type("string.trim").to("0 < string <= 200");

/**
 * One change to a user account. `create_user` is the genesis: it carries the first device's public
 * key and is signed by that device. Every other change is signed by a device active at that point.
 */
export const AccountChange = Companion(
  "AccountChange",
  type
    .or(
      { change_type: "'create_user'", name: UserName, device: DeviceKey.type },
      { change_type: "'rename_user'", name: UserName },
      { change_type: "'add_device'", device: DeviceKey.type },
      { change_type: "'remove_device'", device_id: DeviceId.type },
      { change_type: "'set_short_password'", short_password_hash: ShortPasswordHash.type },
      { change_type: "'set_username'", username: Username.type },
      { change_type: "'link_server'", server: ServerUrl.type },
      { change_type: "'unlink_server'", server: ServerUrl.type },
      { change_type: "'add_passkey'", passkey: Passkey.type },
      { change_type: "'remove_passkey'", credential_id: Base64Url.type },
    )
    .onDeepUndeclaredKey("reject"),
);
export type AccountChange = typeof AccountChange.type.infer;
export type AccountChangeType = AccountChange["change_type"];

/**
 * What a device signs: the change, and who made it, for whom, and when. Unknown keys are refused
 * at every depth: a new field needs a new `version`, so an older replica never accepts an entry
 * that means more than it can read.
 */
export const AccountEntryPayload = Companion(
  "AccountEntryPayload",
  type({
    format: type.unit(ACCOUNT_ENTRY_FORMAT),
    version: type.unit(ACCOUNT_ENTRY_VERSION),
    user_id: UserId.type,
    device_id: DeviceId.type,
    signed_at: "number.epoch",
    change: AccountChange.type,
  }).onDeepUndeclaredKey("reject"),
);
export type AccountEntryPayload = typeof AccountEntryPayload.type.infer;

/**
 * A signed change as stored in the account log. `payload` is kept as the exact string that was
 * signed, so no replica ever has to re-serialize it the same way to check the signature.
 */
export const SignedAccountEntry = Companion(
  "SignedAccountEntry",
  type({
    entry_id: Base64Url.type,
    payload: "string > 0",
    signature: Base64Url.type,
  }).onUndeclaredKey("reject"),
);
export type SignedAccountEntry = typeof SignedAccountEntry.type.infer;

const encoder = new TextEncoder();

/** The id of the entry whose signed payload is `payload`: base64url SHA-256 of it. */
export function accountEntryId(payload: string): string {
  return toBase64Url(sha256(encoder.encode(payload)));
}

export type SignAccountEntryInput = {
  user_id: UserId;
  device_id: DeviceId;
  /** The signing device's secret key (from `deviceKeyPairFromSeed`). */
  secret_key: Uint8Array;
  change: AccountChange;
  signed_at?: number;
};

/** Signs a change with a device key, ready to append to the account log. */
export function signAccountEntry(input: ReadonlyDeep<SignAccountEntryInput>): SignedAccountEntry {
  const payload: AccountEntryPayload = {
    format: ACCOUNT_ENTRY_FORMAT,
    version: ACCOUNT_ENTRY_VERSION,
    user_id: input.user_id,
    device_id: input.device_id,
    signed_at: input.signed_at ?? Date.now(),
    change: AccountChange.type.assert(input.change),
  };
  const text = JSON.stringify(payload);
  return {
    entry_id: accountEntryId(text),
    payload: text,
    signature: signWithDeviceKey(input.secret_key, text, ACCOUNT_ENTRY_CONTEXT),
  };
}

/** Whether `entry` was signed by the device whose public key is `publicKey`. Never throws. */
export function verifyAccountEntrySignature(
  entry: ReadonlyDeep<SignedAccountEntry>,
  publicKey: string,
): boolean {
  return verifyDeviceSignature(publicKey, entry.payload, entry.signature, ACCOUNT_ENTRY_CONTEXT);
}

/**
 * Reads an entry's payload, checking that its id matches it. Returns a reason when the entry cannot
 * be read; the signature is not checked here (it needs the account state to know the key).
 */
export function readAccountEntryPayload(
  entry: ReadonlyDeep<SignedAccountEntry>,
): AccountEntryPayload | string {
  if (accountEntryId(entry.payload) !== entry.entry_id) {
    return "entry_id does not match the payload";
  }
  let json: unknown;
  try {
    json = JSON.parse(entry.payload);
  } catch {
    return "payload is not JSON";
  }
  const result = AccountEntryPayload.type(json);
  if (result instanceof type.errors) {
    return `payload is not a valid account entry: ${result.summary}`;
  }
  return result;
}

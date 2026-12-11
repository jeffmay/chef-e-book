import { type } from "arktype";
import type { ReadonlyDeep } from "type-fest";
import type { DeviceKey, ServerUrl, UserAccount } from "../types/account.ts";
import type { UserId } from "../types/recipeBook.ts";
import {
  readAccountEntryPayload,
  SignedAccountEntry,
  verifyAccountEntrySignature,
  type AccountEntryPayload,
} from "./accountEntry.ts";

export type RejectedAccountEntry = {
  /** The entry's position in the log. */
  index: number;
  /** The entry's id, when it had one. */
  entry_id?: string;
  reason: string;
};

export type AccountReplay = {
  /** `undefined` until a valid `create_user` has been read. */
  account: UserAccount | undefined;
  /** Ids of the entries that were applied, in order. */
  accepted: string[];
  rejected: RejectedAccountEntry[];
};

/**
 * Applies one change to the account, or returns why it cannot be applied. Mutates `account` only
 * when it returns `undefined`.
 */
function applyChange(account: UserAccount, payload: AccountEntryPayload): string | undefined {
  const change = payload.change;
  switch (change.change_type) {
    case "create_user":
      return "the account already exists";
    case "rename_user":
      account.name = change.name;
      return undefined;
    case "add_device":
      if (account.devices.some((d) => d.device_id === change.device.device_id)) {
        return `device ${change.device.device_id} is already on the account`;
      }
      account.devices.push(change.device);
      return undefined;
    case "remove_device": {
      const remaining = account.devices.filter((d) => d.device_id !== change.device_id);
      if (remaining.length === account.devices.length) {
        return `device ${change.device_id} is not on the account`;
      }
      if (remaining.length === 0) {
        return "the last device cannot be removed";
      }
      account.devices = remaining;
      return undefined;
    }
    case "set_short_password":
      account.short_password_hash = change.short_password_hash;
      return undefined;
    case "set_username":
      account.username = change.username;
      return undefined;
    case "link_server":
      if (!account.servers.includes(change.server)) account.servers.push(change.server);
      return undefined;
    case "unlink_server":
      account.servers = account.servers.filter((s: ServerUrl) => s !== change.server);
      return undefined;
    case "add_passkey":
      if (account.passkeys.some((p) => p.credential_id === change.passkey.credential_id)) {
        return "the passkey is already on the account";
      }
      account.passkeys.push(change.passkey);
      return undefined;
    case "remove_passkey": {
      const remaining = account.passkeys.filter((p) => p.credential_id !== change.credential_id);
      if (remaining.length === account.passkeys.length) {
        return "the passkey is not on the account";
      }
      account.passkeys = remaining;
      return undefined;
    }
  }
}

function genesis(payload: AccountEntryPayload): UserAccount | string {
  const change = payload.change;
  if (change.change_type !== "create_user") {
    return "the log must start with create_user";
  }
  if (change.device.device_id !== payload.device_id) {
    return "create_user must be signed by the device it adds";
  }
  const device: DeviceKey = change.device;
  return {
    id: payload.user_id,
    name: change.name,
    created_at: payload.signed_at,
    updated_at: payload.signed_at,
    devices: [device],
    known_device_ids: [],
    servers: [],
    passkeys: [],
  };
}

/**
 * Derives a user's account from their signed log.
 *
 * Entries are taken in log order (the Yjs array order, the same on every replica once merged). The
 * first valid entry must be a `create_user` signed by the device it adds; every later entry must be
 * signed by a device on the account at that point. An entry that fails any check is rejected and
 * skipped, never fatal, so one bad entry cannot hide the account. A repeated entry is skipped.
 */
export function replayAccountLog(userId: UserId, entries: ReadonlyDeep<unknown[]>): AccountReplay {
  let account: UserAccount | undefined;
  const accepted: string[] = [];
  const rejected: RejectedAccountEntry[] = [];
  const seen = new Set<string>();

  entries.forEach((raw, index) => {
    const entry = SignedAccountEntry.type(raw);
    if (entry instanceof type.errors) {
      rejected.push({ index, reason: `not a signed entry: ${entry.summary}` });
      return;
    }
    const reject = (reason: string) => rejected.push({ index, entry_id: entry.entry_id, reason });
    if (seen.has(entry.entry_id)) return;
    seen.add(entry.entry_id);

    const payload = readAccountEntryPayload(entry);
    if (typeof payload === "string") return reject(payload);
    if (payload.user_id !== userId) return reject(`signed for user ${payload.user_id}`);

    if (account === undefined) {
      const created = genesis(payload);
      if (typeof created === "string") return reject(created);
      const key = created.devices[0];
      if (key === undefined || !verifyAccountEntrySignature(entry, key.public_key)) {
        return reject("bad signature");
      }
      account = created;
      accepted.push(entry.entry_id);
      return;
    }

    const signer = account.devices.find((d) => d.device_id === payload.device_id);
    if (signer === undefined) return reject(`device ${payload.device_id} is not on the account`);
    if (!verifyAccountEntrySignature(entry, signer.public_key)) return reject("bad signature");
    const problem = applyChange(account, payload);
    if (problem !== undefined) return reject(problem);
    account.updated_at = Math.max(account.updated_at, payload.signed_at);
    accepted.push(entry.entry_id);
  });

  if (account !== undefined) {
    account.known_device_ids = account.devices.map((d) => d.device_id);
  }
  return { account, accepted, rejected };
}

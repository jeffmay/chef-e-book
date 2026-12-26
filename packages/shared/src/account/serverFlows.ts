import type { ReadonlyDeep } from "type-fest";
import * as Y from "yjs";
import { fromBase64NoPad, toBase64 } from "../crypto/base64.ts";
import { createPkcePair } from "../crypto/pkce.ts";
import { Username, type DeviceKey, type UserAccount } from "../types/account.ts";
import type { UserId } from "../types/recipeBook.ts";
import { SERVER_ORIGIN } from "../yjs/origins.ts";
import type { AccountChange, SignedAccountEntry } from "./accountEntry.ts";
import { readDeviceRequest, signDeviceRequest, type DeviceRequest } from "./deviceRequest.ts";
import type { ApiResult, UserServerApi } from "./serverApi.ts";
import {
  appendAccountEntries,
  checkUserDocUpdate,
  clearSyncFailure,
  getSyncFailuresYmap,
  readUserAccount,
  recordSyncFailure,
} from "./userDoc.ts";

/**
 * Creates and uses passkeys. The web app wraps `navigator.credentials` (through
 * `@simplewebauthn/browser`); tests use a software authenticator. Both take the server's JSON
 * options and return the JSON response the server verifies.
 */
export type PasskeyAuthenticator = {
  create(options: Readonly<Record<string, unknown>>): Promise<unknown>;
  get(options: Readonly<Record<string, unknown>>): Promise<unknown>;
};

/** Signs account changes with this device's key, in order. */
export type AccountSigner = (
  changes: ReadonlyDeep<AccountChange[]>,
) => Promise<SignedAccountEntry[]>;

/** Which step of a flow failed, so the page can say what to do about it. */
export type FlowStep =
  "account" | "username" | "server" | "passkey" | "token" | "user_doc" | "device_request";

export type FlowResult<T> =
  ({ ok: true } & T) | { ok: false; step: FlowStep; status: number; message: string };

function fail(step: FlowStep, status: number, message: string): FlowResult<never> {
  return { ok: false, step, status, message };
}

function fromApi(step: FlowStep, result: ApiResult<unknown> & { ok: false }): FlowResult<never> {
  return fail(step, result.status, result.error);
}

function messageOf(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

/** A copy of `doc` to sign into, so nothing reaches the user's document before the server agrees. */
function scratchCopy(doc: Y.Doc): Y.Doc {
  const copy = new Y.Doc();
  Y.applyUpdate(copy, Y.encodeStateAsUpdate(doc));
  return copy;
}

/**
 * Applies a server's copy of the user's document after checking it like any update: it may only
 * add entries that verify, never remove or rewrite one. Returns why it was refused, if it was.
 */
export function applyServerUserDoc(doc: Y.Doc, userId: UserId, update: Uint8Array): string | null {
  const check = checkUserDocUpdate(Y.encodeStateAsUpdate(doc), update, userId);
  if (!check.ok) return check.reason;
  Y.applyUpdate(doc, update, SERVER_ORIGIN);
  return null;
}

export type LinkServerInput = {
  api: UserServerApi;
  authenticator: PasskeyAuthenticator;
  sign: AccountSigner;
  doc: Y.Doc;
  user_id: UserId;
  /** The username to use on this server (and the account's, from now on). */
  username: string;
  passkey_name?: string;
};

/** Said when linking again cannot log in: the only other way in is for the server to forget them. */
const KNOWN_USER = "This server already knows you, so linking it again needs your passkey for it.";
const LOST_PASSKEY =
  "Try again, or if you no longer have that passkey, ask the server's admin to remove you (admin " +
  "console, Book users), then link again. Removing you also deletes the books on that server " +
  "that only you own; the copies on this device stay.";

/** Whether a passkey was refused because the authenticator already holds one the server listed. */
function alreadyRegistered(e: unknown): boolean {
  return e instanceof Error && e.name === "InvalidStateError";
}

/**
 * Sends the account, with the changes signed into `scratch`, to a server this device has a session
 * with, and applies its copy to `doc`.
 */
async function sendLinkedAccount(
  input: ReadonlyDeep<{ api: UserServerApi; user_id: UserId }> & { doc: Y.Doc; scratch: Y.Doc },
): Promise<FlowResult<{ account: UserAccount }>> {
  const { api, user_id, doc, scratch } = input;
  const reply = await api.syncUser(toBase64(Y.encodeStateAsUpdate(scratch)));
  if (!reply.ok) return fromApi("server", reply);
  const refused = applyServerUserDoc(doc, user_id, fromBase64NoPad(reply.value.update));
  if (refused !== null) return fail("user_doc", 0, `The server's copy was refused: ${refused}`);
  const account = readUserAccount(doc, user_id);
  return account === undefined
    ? fail("user_doc", 0, "The account could not be read after linking.")
    : { ok: true, account };
}

/** Links a server that already stores the user: logs in with their passkey, making no new one. */
async function relinkServer(
  input: ReadonlyDeep<{
    api: UserServerApi;
    authenticator: PasskeyAuthenticator;
    user_id: UserId;
    username: string;
  }> & { doc: Y.Doc; scratch: Y.Doc },
): Promise<FlowResult<{ account: UserAccount }>> {
  const { api, authenticator, user_id, username, doc, scratch } = input;
  // A username the server knows narrows the passkeys offered to its own, not other servers'. One
  // it does not know (renamed since) offers them all, and the passkey says who it is.
  const login = await logIn({ api, authenticator, username });
  if (!login.ok) {
    return login.step === "passkey"
      ? fail("passkey", login.status, `${KNOWN_USER} ${login.message} ${LOST_PASSKEY}`)
      : login;
  }
  if (login.user_id !== user_id) {
    await api.logout();
    return fail("passkey", 0, "That passkey belongs to another user. Use this user's passkey.");
  }
  return sendLinkedAccount({ api, user_id, doc, scratch });
}

/**
 * Joins a server: links it and sets the username in the account, creates a passkey for it, signs
 * that passkey into the account, and logs in. A server that already stores the user (linked before,
 * then unlinked or logged out) is logged in to with that passkey instead, and no other is made. The
 * changes are signed into a copy first and reach `doc` only once the server has accepted them, so a
 * refusal (a taken username, a cancelled passkey) leaves the account as it was.
 */
export async function linkServer(
  input: ReadonlyDeep<Omit<LinkServerInput, "doc">> & { doc: Y.Doc },
): Promise<FlowResult<{ account: UserAccount }>> {
  const { api, authenticator, sign, doc, user_id } = input;
  const account = readUserAccount(doc, user_id);
  if (account === undefined) return fail("account", 0, "This device has no account to link.");
  const username = Username.type(input.username);
  if (typeof username !== "string") {
    return fail(
      "username",
      0,
      "A username is 3 to 32 of a-z, 0-9, _ . or -, starting with a letter or digit.",
    );
  }

  const scratch = scratchCopy(doc);
  const changes: AccountChange[] = [];
  if (account.username !== username) changes.push({ change_type: "set_username", username });
  if (!account.servers.includes(api.server)) {
    changes.push({ change_type: "link_server", server: api.server });
  }
  try {
    appendAccountEntries(scratch, await sign(changes));
  } catch (e) {
    return fail("account", 0, messageOf(e));
  }

  const pkce = createPkcePair();
  const options = await api.registerOptions({
    user_id,
    user_doc: toBase64(Y.encodeStateAsUpdate(scratch)),
    code_challenge: pkce.code_challenge,
    code_challenge_method: "S256",
  });
  if (!options.ok) {
    if (options.code === "user_exists") {
      return relinkServer({ api, authenticator, user_id, username, doc, scratch });
    }
    return fromApi(options.status === 409 ? "username" : "server", options);
  }

  let credential: unknown;
  try {
    credential = await authenticator.create(options.value.options);
  } catch (e) {
    // With a session already open here, the server offers to add a passkey, which an
    // authenticator that holds this user's refuses: there is nothing to add, only to sync.
    if (alreadyRegistered(e)) {
      const me = await api.me();
      if (me.ok && me.value.user_id === user_id) {
        return sendLinkedAccount({ api, user_id, doc, scratch });
      }
    }
    return fail("passkey", 0, `No passkey was made: ${messageOf(e)}`);
  }
  const verified = await api.registerVerify({
    registration_id: options.value.registration_id,
    response: credential,
    ...(input.passkey_name !== undefined && { passkey_name: input.passkey_name }),
  });
  if (!verified.ok) return fromApi("passkey", verified);

  try {
    appendAccountEntries(
      scratch,
      await sign([{ change_type: "add_passkey", passkey: verified.value.passkey }]),
    );
  } catch (e) {
    return fail("account", 0, messageOf(e));
  }
  const complete = await api.registerComplete({
    registration_id: options.value.registration_id,
    user_doc_update: toBase64(Y.encodeStateAsUpdate(scratch)),
  });
  if (!complete.ok) return fromApi(complete.status === 409 ? "username" : "server", complete);

  // The server's copy holds everything signed above; check it like any server reply.
  const refused = applyServerUserDoc(doc, user_id, fromBase64NoPad(complete.value.user_doc));
  if (refused !== null) return fail("user_doc", 0, `The server's copy was refused: ${refused}`);

  const token = await api.exchangeCode(complete.value.code, pkce.code_verifier);
  if (!token.ok) return fromApi("token", token);

  const linked = readUserAccount(doc, user_id);
  return linked === undefined
    ? fail("user_doc", 0, "The account could not be read after joining.")
    : { ok: true, account: linked };
}

/**
 * Logs in to a server with a passkey (one for `username`, or any the authenticator offers) and
 * returns whose session it is.
 */
export async function logIn(
  input: ReadonlyDeep<{
    api: UserServerApi;
    authenticator: PasskeyAuthenticator;
    username?: string;
  }>,
): Promise<FlowResult<{ user_id: UserId }>> {
  const { api, authenticator } = input;
  const pkce = createPkcePair();
  const options = await api.loginOptions(
    input.username === undefined || input.username.trim() === ""
      ? {}
      : { username: input.username.trim() },
  );
  if (!options.ok) return fromApi("server", options);
  let assertion: unknown;
  try {
    assertion = await authenticator.get(options.value.options);
  } catch (e) {
    return fail("passkey", 0, `No passkey was used: ${messageOf(e)}`);
  }
  const verified = await api.loginVerify({
    login_id: options.value.login_id,
    response: assertion,
    code_challenge: pkce.code_challenge,
    code_challenge_method: "S256",
  });
  if (!verified.ok) return fromApi("passkey", verified);
  const token = await api.exchangeCode(verified.value.code, pkce.code_verifier);
  if (!token.ok) return fromApi("token", token);
  const me = await api.me();
  if (!me.ok) return fromApi("token", me);
  return { ok: true, user_id: me.value.user_id };
}

export type SyncUserOutcome =
  | { status: "synced" }
  /** No session (or it expired and could not be refreshed): log in again. */
  | { status: "logged_out" }
  /** The server refused this device's update; recorded as a sync failure on the user. */
  | { status: "refused"; message: string }
  /** The server's copy did not pass this device's check, so none of it was applied. */
  | { status: "invalid"; message: string }
  | { status: "unavailable"; message: string };

/** The failure id for one kind of problem on one server, so a repeat replaces the last one. */
export function syncFailureId(operation: string, server: string): string {
  return `${operation} ${server}`;
}

/**
 * Sends the user's document to a server and applies the server's whole copy back. A refusal is
 * recorded on the user (so every device shows it) and cleared again by the next sync that works.
 * Everything this writes to `doc` uses `SERVER_ORIGIN`, so a caller that syncs on local edits
 * does not sync again because of it.
 */
export async function syncUserDoc(
  input: ReadonlyDeep<{ api: UserServerApi; user_id: UserId; now?: number }> & { doc: Y.Doc },
): Promise<SyncUserOutcome> {
  const { api, doc, user_id } = input;
  const failureId = syncFailureId("sync_user", api.server);
  const reply = await api.syncUser(toBase64(Y.encodeStateAsUpdate(doc)));
  if (!reply.ok) {
    if (reply.status === 401) return { status: "logged_out" };
    if (reply.status === 0 || reply.status >= 500) {
      return { status: "unavailable", message: reply.error };
    }
    // Written as the server's doing (not an edit here), so it does not set off another sync.
    doc.transact(() => {
      recordSyncFailure(doc, {
        failure_id: failureId,
        server: api.server,
        operation: "sync_user",
        message: reply.error,
        failed_at: input.now ?? Date.now(),
      });
    }, SERVER_ORIGIN);
    return { status: "refused", message: reply.error };
  }
  const refused = applyServerUserDoc(doc, user_id, fromBase64NoPad(reply.value.update));
  if (refused !== null) return { status: "invalid", message: refused };
  if (getSyncFailuresYmap(doc).has(failureId)) {
    doc.transact(() => clearSyncFailure(doc, failureId), SERVER_ORIGIN);
  }
  return { status: "synced" };
}

export type NewDeviceKey = {
  device: DeviceKey;
  secret_key: Uint8Array;
};

/**
 * Logs in from a device the account does not know yet: fetches the account and asks to join it
 * with `key`. The device can read the account (and, later, sync books) at once, but signs nothing
 * until a device already on the account approves the request. Returns the account's document.
 */
export async function joinFromNewDevice(
  input: ReadonlyDeep<{
    api: UserServerApi;
    authenticator: PasskeyAuthenticator;
    username?: string;
    key: NewDeviceKey;
    now?: number;
  }>,
): Promise<FlowResult<{ user_id: UserId; doc: Y.Doc; account: UserAccount }>> {
  const login = await logIn(input);
  if (!login.ok) return login;
  const copy = await input.api.syncUser();
  if (!copy.ok) return fromApi("user_doc", copy);
  const doc = new Y.Doc();
  const check = checkUserDocUpdate(null, fromBase64NoPad(copy.value.update), login.user_id);
  if (!check.ok) return fail("user_doc", 0, `The server's copy was refused: ${check.reason}`);
  Y.applyUpdate(doc, fromBase64NoPad(copy.value.update), SERVER_ORIGIN);
  const request = signDeviceRequest({
    user_id: login.user_id,
    device: input.key.device,
    secret_key: input.key.secret_key,
    ...(input.now !== undefined && { requested_at: input.now }),
  });
  const asked = await input.api.requestDevice(request);
  if (!asked.ok) return fromApi("device_request", asked);
  return { ok: true, user_id: login.user_id, doc, account: check.account };
}

/**
 * Approves a device's request to join the account: checks it is for this user and signed by the
 * key it names, then signs `add_device` for it into `doc`. The caller syncs afterwards, which also
 * clears the request on the server.
 */
export async function approveDeviceRequest(
  input: ReadonlyDeep<{ user_id: UserId; request: DeviceRequest; sign: AccountSigner }> & {
    doc: Y.Doc;
  },
): Promise<FlowResult<{ device: DeviceKey }>> {
  const payload = readDeviceRequest(input.request);
  if (typeof payload === "string") return fail("device_request", 0, payload);
  if (payload.user_id !== input.user_id) {
    return fail("device_request", 0, "The request is for another user.");
  }
  try {
    appendAccountEntries(
      input.doc,
      await input.sign([{ change_type: "add_device", device: payload.device }]),
    );
  } catch (e) {
    return fail("account", 0, messageOf(e));
  }
  return { ok: true, device: payload.device };
}

import { type } from "arktype";
import type { ReadonlyDeep } from "type-fest";
import * as Y from "yjs";
import { SyncFailure, type UserAccount } from "../types/account.ts";
import type { UserId } from "../types/recipeBook.ts";
import { SignedAccountEntry } from "./accountEntry.ts";
import { replayAccountLog, type AccountReplay } from "./replayAccountLog.ts";

/** The signed changes the account is derived from (a `Y.Array` of `SignedAccountEntry`). */
export const ACCOUNT_LOG_KEY = "account_log";
/** Updates a server refused or could not take (a `Y.Map` of `SyncFailure` by `failure_id`). */
export const SYNC_FAILURES_KEY = "sync_failures";

const USER_DOC_ROOTS: ReadonlySet<string> = new Set([ACCOUNT_LOG_KEY, SYNC_FAILURES_KEY]);

export function getAccountLogYarray(doc: Y.Doc): Y.Array<unknown> {
  return doc.getArray(ACCOUNT_LOG_KEY);
}

export function getSyncFailuresYmap(doc: Y.Doc): Y.Map<unknown> {
  return doc.getMap(SYNC_FAILURES_KEY);
}

/** Every entry in the log as stored, in log order (including any that do not verify). */
export function getAccountEntries(doc: Y.Doc): unknown[] {
  return getAccountLogYarray(doc).toArray();
}

/** Replays the user document's log. See `replayAccountLog`. */
export function replayUserDoc(doc: Y.Doc, userId: UserId): AccountReplay {
  return replayAccountLog(userId, getAccountEntries(doc));
}

/** The user's account, or `undefined` while the log holds no valid `create_user`. */
export function readUserAccount(doc: Y.Doc, userId: UserId): UserAccount | undefined {
  return replayUserDoc(doc, userId).account;
}

/**
 * Appends signed entries to the log, skipping any already in it, in one transaction. Returns the
 * ids of the entries it appended.
 */
export function appendAccountEntries(
  doc: Y.Doc,
  entries: ReadonlyDeep<SignedAccountEntry[]>,
): string[] {
  const log = getAccountLogYarray(doc);
  const present = new Set(
    log.toArray().flatMap((raw) => {
      const entry = SignedAccountEntry.type(raw);
      return entry instanceof type.errors ? [] : [entry.entry_id];
    }),
  );
  const added: string[] = [];
  doc.transact(() => {
    for (const entry of entries) {
      if (present.has(entry.entry_id)) continue;
      present.add(entry.entry_id);
      log.push([{ entry_id: entry.entry_id, payload: entry.payload, signature: entry.signature }]);
      added.push(entry.entry_id);
    }
  });
  return added;
}

/** Every stored failure that is valid, oldest first. A malformed one is skipped. */
export function getSyncFailures(doc: Y.Doc): SyncFailure[] {
  const failures: SyncFailure[] = [];
  getSyncFailuresYmap(doc).forEach((raw) => {
    const failure = SyncFailure.type(raw);
    if (failure instanceof type.errors) return;
    failures.push(failure);
  });
  return failures.sort((a, b) => a.failed_at - b.failed_at);
}

export function recordSyncFailure(doc: Y.Doc, failure: ReadonlyDeep<SyncFailure>): void {
  getSyncFailuresYmap(doc).set(failure.failure_id, SyncFailure.type.assert(failure));
}

export function clearSyncFailure(doc: Y.Doc, failureId: string): void {
  getSyncFailuresYmap(doc).delete(failureId);
}

export type UserDocUpdateCheck =
  | { ok: true; account: UserAccount; new_entry_ids: string[] }
  | { ok: false; reason: string };

function entryIds(entries: readonly unknown[]): string[] {
  return entries.flatMap((raw) => {
    const entry = SignedAccountEntry.type(raw);
    return entry instanceof type.errors ? [] : [entry.entry_id];
  });
}

/**
 * Decides whether `update` may be applied to a user document whose current state is `state`.
 * Servers run it on every update a client sends, and clients on every update a server sends back,
 * so neither side can slip in an account change that no device of the user signed.
 *
 * The update is applied to a scratch copy and refused when it:
 * - cannot be applied, or adds a root other than the log and the failures;
 * - removes a log entry, or makes an entry that was accepted invalid;
 * - adds an entry that does not verify;
 * - leaves no valid account (the first update must carry the `create_user`);
 * - stores a malformed sync failure.
 */
export function checkUserDocUpdate(
  state: Uint8Array | null,
  update: Uint8Array,
  userId: UserId,
): UserDocUpdateCheck {
  const before = new Y.Doc();
  if (state !== null) Y.applyUpdate(before, state);
  const beforeEntries = getAccountEntries(before);
  const beforeReplay = replayAccountLog(userId, beforeEntries);

  const after = new Y.Doc();
  try {
    if (state !== null) Y.applyUpdate(after, state);
    Y.applyUpdate(after, update);
  } catch {
    return { ok: false, reason: "the update cannot be applied" };
  }

  for (const key of after.share.keys()) {
    if (!USER_DOC_ROOTS.has(key)) {
      return {
        ok: false,
        reason: `the update writes "${key}", which a user document does not have`,
      };
    }
  }

  const afterEntries = getAccountEntries(after);
  const afterIds = new Set(entryIds(afterEntries));
  for (const id of entryIds(beforeEntries)) {
    if (!afterIds.has(id)) return { ok: false, reason: `the update removes entry ${id}` };
  }
  if (afterEntries.length < beforeEntries.length) {
    return { ok: false, reason: "the update removes log entries" };
  }

  const afterReplay = replayAccountLog(userId, afterEntries);
  const acceptedAfter = new Set(afterReplay.accepted);
  for (const id of beforeReplay.accepted) {
    if (!acceptedAfter.has(id)) {
      return { ok: false, reason: `the update invalidates entry ${id}` };
    }
  }
  const knownBefore = new Set(entryIds(beforeEntries));
  // Malformed values have no id to compare, so compare how many there are instead: what was
  // already stored must not block every later update.
  const unreadable = (replay: AccountReplay) =>
    replay.rejected.filter((r) => r.entry_id === undefined).length;
  if (unreadable(afterReplay) > unreadable(beforeReplay)) {
    return { ok: false, reason: "the update adds a value that is not a signed entry" };
  }
  const newRejected = afterReplay.rejected.filter(
    (r) => r.entry_id !== undefined && !knownBefore.has(r.entry_id),
  );
  const firstRejected = newRejected[0];
  if (firstRejected !== undefined) {
    return {
      ok: false,
      reason: `entry ${firstRejected.entry_id ?? `#${firstRejected.index}`} was refused: ${firstRejected.reason}`,
    };
  }
  if (afterReplay.account === undefined) {
    return { ok: false, reason: "the user document has no create_user entry" };
  }

  for (const [key, raw] of getSyncFailuresYmap(after).entries()) {
    const failure = SyncFailure.type(raw);
    if (failure instanceof type.errors) {
      return { ok: false, reason: `sync failure ${key} is malformed: ${failure.summary}` };
    }
    if (failure.failure_id !== key) {
      return { ok: false, reason: `sync failure ${key} is stored under the wrong key` };
    }
  }

  return {
    ok: true,
    account: afterReplay.account,
    new_entry_ids: afterReplay.accepted.filter((id) => !knownBefore.has(id)),
  };
}

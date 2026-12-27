import {
  checkUserDocUpdate,
  Companion,
  readUserAccount,
  recordSyncFailure,
  SERVER_ORIGIN,
  UserId,
  type ServerUrl,
  type UserAccount,
  type Username,
} from "@recipe-book/shared";
import { type } from "arktype";
import * as Y from "yjs";
import type { DocumentStore } from "../storage/types.ts";
import { type KeyedLock } from "../coordination/keyedLock.ts";
import { createMemoryCoordination } from "../coordination/coordination.ts";
import { hashedKey, loadJson, saveJson } from "./storeKeys.ts";

const UsernameRecord = Companion(
  "UsernameRecord",
  type({ user_id: UserId.type, username: "string > 0" }),
);

/** What the server keeps about a passkey besides the account: who it belongs to and its counter. */
export const PasskeyRecord = Companion(
  "PasskeyRecord",
  type({ user_id: UserId.type, counter: "number.integer >= 0" }),
);
export type PasskeyRecord = typeof PasskeyRecord.type.infer;

export type UserUpdateResult =
  | {
      ok: true;
      state: Uint8Array;
      account: UserAccount;
      /** The username this server holds for the user, which may lag the account's (when taken). */
      username: Username | undefined;
    }
  | { ok: false; status: number; reason: string };

function stateOf(doc: Y.Doc): Uint8Array {
  return Y.encodeStateAsUpdate(doc);
}

/**
 * The users this server knows: their documents (`users` store), the usernames reserved here and the
 * passkeys' counters (`auth_state` store). Every change to a user runs under that user's lock.
 * Usernames are shared by everyone, so they are claimed by compare-and-swap (the first writer of
 * `username-<hash>` wins) instead of a lock all users would queue on.
 */
export class UserRepository {
  private readonly users: DocumentStore;
  private readonly authState: DocumentStore;
  private readonly server: ServerUrl;
  private readonly locks: KeyedLock;
  private readonly now: () => number;

  constructor(
    users: DocumentStore,
    authState: DocumentStore,
    server: ServerUrl,
    now: () => number = Date.now,
    locks: KeyedLock = createMemoryCoordination(now).locks("users"),
  ) {
    this.locks = locks;
    this.users = users;
    this.authState = authState;
    this.server = server;
    this.now = now;
  }

  async loadState(userId: UserId): Promise<Uint8Array | null> {
    return this.users.load(userId);
  }

  async loadAccount(userId: UserId): Promise<UserAccount | undefined> {
    const state = await this.loadState(userId);
    if (state === null) return undefined;
    const doc = new Y.Doc();
    Y.applyUpdate(doc, state);
    return readUserAccount(doc, userId);
  }

  /** The user holding `username` on this server. */
  async usernameOwner(username: string): Promise<UserId | undefined> {
    const record = UsernameRecord.type(
      await loadJson(this.authState, hashedKey("username", username)),
    );
    return record instanceof type.errors ? undefined : record.user_id;
  }

  /** The username this server has reserved for `userId`. */
  async reservedUsername(userId: UserId): Promise<Username | undefined> {
    const record = UsernameRecord.type(
      await loadJson(this.authState, hashedKey("user-username", userId)),
    );
    if (record instanceof type.errors) return undefined;
    const account = await this.loadAccount(userId);
    // The reservation is only meaningful while it is still the name the account signed for.
    return account?.username === record.username ? account.username : undefined;
  }

  async passkeyRecord(credentialId: string): Promise<PasskeyRecord | undefined> {
    const record = PasskeyRecord.type(
      await loadJson(this.authState, hashedKey("passkey", credentialId)),
    );
    return record instanceof type.errors ? undefined : record;
  }

  async savePasskeyRecord(credentialId: string, record: PasskeyRecord): Promise<void> {
    await saveJson(this.authState, hashedKey("passkey", credentialId), record);
  }

  /**
   * Applies a client's update to a user document (creating it when `allowCreate`), after
   * `checkUserDocUpdate`, then makes the username reserved here follow the account's. When the
   * account's new username is taken here, the change is kept in the document (it is signed) but the
   * reservation stays, and a sync failure is recorded on the user so every device can show it.
   */
  async applyUpdate(
    userId: UserId,
    update: Uint8Array,
    options: { allowCreate: boolean },
  ): Promise<UserUpdateResult> {
    return this.locks.run(userId, async () => {
      const state = await this.users.load(userId);
      if (state === null && !options.allowCreate) {
        return { ok: false, status: 404, reason: "unknown user" };
      }
      const check = checkUserDocUpdate(state, update, userId);
      if (!check.ok) return { ok: false, status: 400, reason: check.reason };

      const doc = new Y.Doc();
      if (state !== null) Y.applyUpdate(doc, state);
      Y.applyUpdate(doc, update);

      const username = await this.reconcileUsername(doc, userId, check.account);
      const next = stateOf(doc);
      await this.users.save(userId, next);
      return { ok: true, state: next, account: check.account, username };
    });
  }

  /**
   * Forgets a user on this server: their document, the username reserved for them and their
   * passkeys' counters, so they can no longer log in or sync. Their devices keep their own copies.
   */
  async remove(userId: UserId): Promise<void> {
    await this.locks.run(userId, async () => {
      const account = await this.loadAccount(userId);
      for (const passkey of account?.passkeys ?? []) {
        const key = hashedKey("passkey", passkey.credential_id);
        const record = PasskeyRecord.type(await loadJson(this.authState, key));
        if (!(record instanceof type.errors) && record.user_id === userId) {
          await this.authState.delete(key);
        }
      }
      const held = UsernameRecord.type(
        await loadJson(this.authState, hashedKey("user-username", userId)),
      );
      if (!(held instanceof type.errors) && (await this.usernameOwner(held.username)) === userId) {
        await this.authState.delete(hashedKey("username", held.username));
      }
      await this.authState.delete(hashedKey("user-username", userId));
      await this.users.delete(userId);
    });
  }

  private async reconcileUsername(
    doc: Y.Doc,
    userId: UserId,
    account: UserAccount,
  ): Promise<Username | undefined> {
    const current = UsernameRecord.type(
      await loadJson(this.authState, hashedKey("user-username", userId)),
    );
    const held = current instanceof type.errors ? undefined : current.username;
    const wanted = account.username;
    if (wanted === undefined || wanted === held) return wanted;

    // The claim is one conditional create: of users racing for a name, exactly one writes it. A
    // claim this user already holds (a crash between the steps below) is theirs to finish.
    const record = { user_id: userId, username: wanted };
    const claimed = await this.authState.saveIfAbsent(
      hashedKey("username", wanted),
      new TextEncoder().encode(JSON.stringify(record)),
    );
    const owner = claimed ? userId : await this.usernameOwner(wanted);
    if (owner !== userId) {
      doc.transact(() => {
        recordSyncFailure(doc, {
          failure_id: hashedKey("username-taken", `${this.server} ${wanted}`),
          server: this.server,
          operation: "sync_user",
          message: `The username "${wanted}" is taken on ${this.server}.`,
          failed_at: this.now(),
        });
      }, SERVER_ORIGIN);
      return undefined;
    }

    // Give up the old name only once the new one is ours, and only if it is still ours to give
    if (held !== undefined && (await this.usernameOwner(held)) === userId) {
      await this.authState.delete(hashedKey("username", held));
    }
    await saveJson(this.authState, hashedKey("user-username", userId), record);
    return wanted;
  }
}

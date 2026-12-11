import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { testDevice, testUser, testUserDoc } from "../../fixtures/account.ts";
import { ServerUrl, type SyncFailure } from "../../types/account.ts";
import {
  appendAccountEntries,
  checkUserDocUpdate,
  clearSyncFailure,
  getAccountEntries,
  getAccountLogYarray,
  getSyncFailures,
  getSyncFailuresYmap,
  readUserAccount,
  recordSyncFailure,
} from "../userDoc.ts";

const server = ServerUrl.type.assert("https://sync.example.com");

/** The update that turns `from` into `to`: what a client would send after editing its copy. */
function diff(from: Y.Doc, to: Y.Doc): Uint8Array {
  return Y.encodeStateAsUpdate(to, Y.encodeStateVector(from));
}

function clone(doc: Y.Doc): Y.Doc {
  const copy = new Y.Doc();
  Y.applyUpdate(copy, Y.encodeStateAsUpdate(doc));
  return copy;
}

function failure(id: string, failedAt: number): SyncFailure {
  return {
    failure_id: id,
    server,
    operation: "sync_book",
    message: "Forbidden",
    failed_at: failedAt,
  };
}

describe("user document", () => {
  it("appends entries once and reads the account back", () => {
    const user = testUser("u1", "Ada");
    const doc = new Y.Doc();
    const rename = user.sign({ change_type: "rename_user", name: "Ada L." });
    expect(appendAccountEntries(doc, [user.genesis, rename])).toEqual([
      user.genesis.entry_id,
      rename.entry_id,
    ]);
    expect(appendAccountEntries(doc, [rename])).toEqual([]);
    expect(getAccountEntries(doc)).toHaveLength(2);
    expect(readUserAccount(doc, user.user_id)?.name).toBe("Ada L.");
  });

  it("records, lists (oldest first) and clears sync failures", () => {
    const doc = new Y.Doc();
    recordSyncFailure(doc, failure("b", 20));
    recordSyncFailure(doc, failure("a", 10));
    getSyncFailuresYmap(doc).set("bad", { nope: true });
    expect(getSyncFailures(doc).map((f) => f.failure_id)).toEqual(["a", "b"]);
    clearSyncFailure(doc, "a");
    expect(getSyncFailures(doc).map((f) => f.failure_id)).toEqual(["b"]);
  });
});

describe("checkUserDocUpdate", () => {
  it("accepts a new user document that starts with create_user", () => {
    const user = testUser("u1", "Ada");
    const doc = testUserDoc(user);
    const result = checkUserDocUpdate(null, Y.encodeStateAsUpdate(doc), user.user_id);
    expect(result).toMatchObject({ ok: true, new_entry_ids: [user.genesis.entry_id] });
  });

  it("refuses a new user document without create_user", () => {
    const user = testUser("u1", "Ada");
    const doc = testUserDoc(user, [user.sign({ change_type: "rename_user", name: "X" })], false);
    const result = checkUserDocUpdate(null, Y.encodeStateAsUpdate(doc), user.user_id);
    expect(result).toMatchObject({ ok: false });
  });

  it("refuses a user document for another user id", () => {
    const ada = testUser("u1", "Ada");
    const bob = testUser("u2", "Bob");
    const result = checkUserDocUpdate(null, Y.encodeStateAsUpdate(testUserDoc(ada)), bob.user_id);
    expect(result.ok).toBe(false);
  });

  it("accepts appended entries signed by a device on the account", () => {
    const user = testUser("u1", "Ada");
    const serverCopy = testUserDoc(user);
    const client = clone(serverCopy);
    const link = user.sign({ change_type: "link_server", server });
    appendAccountEntries(client, [link]);
    const result = checkUserDocUpdate(
      Y.encodeStateAsUpdate(serverCopy),
      diff(serverCopy, client),
      user.user_id,
    );
    expect(result).toMatchObject({ ok: true, new_entry_ids: [link.entry_id] });
    expect(result.ok && result.account.servers).toEqual([server]);
  });

  it("accepts entries two devices appended concurrently", () => {
    const user = testUser("u1", "Ada");
    const tablet = testDevice("tablet", 2);
    const base = testUserDoc(user, [user.sign({ change_type: "add_device", device: tablet.key })]);
    const a = clone(base);
    const b = clone(base);
    appendAccountEntries(a, [user.sign({ change_type: "rename_user", name: "A" })]);
    appendAccountEntries(b, [user.sign({ change_type: "link_server", server }, tablet)]);
    Y.applyUpdate(a, Y.encodeStateAsUpdate(b));
    const result = checkUserDocUpdate(Y.encodeStateAsUpdate(b), diff(b, a), user.user_id);
    expect(result.ok).toBe(true);
  });

  it("refuses an entry no device on the account signed", () => {
    const user = testUser("u1", "Ada");
    const serverCopy = testUserDoc(user);
    const client = clone(serverCopy);
    appendAccountEntries(client, [
      user.sign({ change_type: "rename_user", name: "M" }, testDevice("x", 9)),
    ]);
    const result = checkUserDocUpdate(
      Y.encodeStateAsUpdate(serverCopy),
      diff(serverCopy, client),
      user.user_id,
    );
    expect(result).toMatchObject({ ok: false });
    expect(!result.ok && result.reason).toMatch(/was refused: device .* is not on the account/);
  });

  it("refuses an update that removes an entry", () => {
    const user = testUser("u1", "Ada");
    const serverCopy = testUserDoc(user, [user.sign({ change_type: "rename_user", name: "B" })]);
    const client = clone(serverCopy);
    getAccountLogYarray(client).delete(1, 1);
    const result = checkUserDocUpdate(
      Y.encodeStateAsUpdate(serverCopy),
      diff(serverCopy, client),
      user.user_id,
    );
    expect(result).toMatchObject({ ok: false });
    expect(!result.ok && result.reason).toMatch(/removes entry/);
  });

  it("refuses an update that invalidates an accepted entry", () => {
    const user = testUser("u1", "Ada");
    const tablet = testDevice("tablet", 2);
    const addTablet = user.sign({ change_type: "add_device", device: tablet.key });
    const serverCopy = testUserDoc(user, [
      addTablet,
      user.sign({ change_type: "rename_user", name: "T" }, tablet),
    ]);
    const client = clone(serverCopy);
    // A removal slipped in ahead of the tablet's rename would make that rename invalid.
    getAccountLogYarray(client).insert(2, [
      user.sign({ change_type: "remove_device", device_id: tablet.key.device_id }),
    ]);
    const result = checkUserDocUpdate(
      Y.encodeStateAsUpdate(serverCopy),
      diff(serverCopy, client),
      user.user_id,
    );
    expect(!result.ok && result.reason).toMatch(/invalidates entry/);
  });

  it("refuses an update that adds another root", () => {
    const user = testUser("u1", "Ada");
    const serverCopy = testUserDoc(user);
    const client = clone(serverCopy);
    client.getMap("password").set("hash", "x");
    const result = checkUserDocUpdate(
      Y.encodeStateAsUpdate(serverCopy),
      diff(serverCopy, client),
      user.user_id,
    );
    expect(!result.ok && result.reason).toMatch(/writes "password"/);
  });

  it("refuses a value in the log that is not a signed entry", () => {
    const user = testUser("u1", "Ada");
    const serverCopy = testUserDoc(user);
    const client = clone(serverCopy);
    getAccountLogYarray(client).push(["junk"]);
    const result = checkUserDocUpdate(
      Y.encodeStateAsUpdate(serverCopy),
      diff(serverCopy, client),
      user.user_id,
    );
    expect(!result.ok && result.reason).toMatch(/not a signed entry/);
  });

  it("accepts recording and clearing a sync failure", () => {
    const user = testUser("u1", "Ada");
    const serverCopy = testUserDoc(user);
    recordSyncFailure(serverCopy, failure("f1", 5));
    const client = clone(serverCopy);
    recordSyncFailure(client, failure("f2", 6));
    clearSyncFailure(client, "f1");
    const result = checkUserDocUpdate(
      Y.encodeStateAsUpdate(serverCopy),
      diff(serverCopy, client),
      user.user_id,
    );
    expect(result.ok).toBe(true);
  });

  it("refuses a malformed or misfiled sync failure", () => {
    const user = testUser("u1", "Ada");
    const serverCopy = testUserDoc(user);
    const malformed = clone(serverCopy);
    getSyncFailuresYmap(malformed).set("f1", { failure_id: "f1" });
    expect(
      checkUserDocUpdate(
        Y.encodeStateAsUpdate(serverCopy),
        diff(serverCopy, malformed),
        user.user_id,
      ).ok,
    ).toBe(false);
    const misfiled = clone(serverCopy);
    getSyncFailuresYmap(misfiled).set("other", failure("f1", 1));
    const result = checkUserDocUpdate(
      Y.encodeStateAsUpdate(serverCopy),
      diff(serverCopy, misfiled),
      user.user_id,
    );
    expect(!result.ok && result.reason).toMatch(/wrong key/);
  });

  it("refuses an update that cannot be applied", () => {
    const user = testUser("u1", "Ada");
    const state = Y.encodeStateAsUpdate(testUserDoc(user));
    const result = checkUserDocUpdate(state, new Uint8Array([255, 255, 255]), user.user_id);
    expect(result).toEqual({ ok: false, reason: "the update cannot be applied" });
  });
});

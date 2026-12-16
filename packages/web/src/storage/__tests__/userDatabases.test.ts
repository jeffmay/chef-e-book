import {
  fixedId,
  readUserAccount,
  ShortPasswordHash,
  testUser,
  testUserDoc,
  UserId,
  type ShortPasswordOptions,
} from "@recipe-book/shared";
import { IDBFactory, IDBKeyRange } from "fake-indexeddb";
import { beforeEach, describe, expect, it } from "vitest";
import * as Y from "yjs";
import { deleteDeviceKey, loadDeviceKey } from "../deviceKeyStore.ts";
import {
  adoptDeviceUser,
  createDeviceUser,
  describeThisDevice,
  loadUserDoc,
  newDeviceKey,
  signAccountChanges,
  signUserChanges,
  unlockDeviceUser,
} from "../userDatabases.ts";

/** Cheap argon2 settings, so tests do not spend seconds hashing. */
const CHEAP = { params: { m: 64, t: 1, p: 1 } } as const satisfies ShortPasswordOptions;

beforeEach(() => {
  globalThis.indexedDB = new IDBFactory();
  globalThis.IDBKeyRange = IDBKeyRange;
});

async function accountOf(entry: Awaited<ReturnType<typeof createDeviceUser>>) {
  const user = await loadUserDoc(entry.id);
  try {
    return readUserAccount(user.doc, entry.id);
  } finally {
    await user.dispose();
  }
}

describe("createDeviceUser", () => {
  it("stores a signed account and this device's key for it", async () => {
    const entry = await createDeviceUser({ name: "  Ada ", now: 5_000 });
    expect(entry).toMatchObject({ name: "Ada", has_short_password: false, created_at: 5_000 });
    const account = await accountOf(entry);
    expect(account?.name).toBe("Ada");
    expect(account?.devices.map((d) => d.device_id)).toEqual([entry.device_id]);
    expect((await loadDeviceKey(entry.id))?.device_id).toBe(entry.device_id);
  });

  it("gives every user their own device key", async () => {
    const ada = await createDeviceUser({ name: "Ada" });
    const bob = await createDeviceUser({ name: "Bob" });
    expect(ada.device_id).not.toBe(bob.device_id);
    const [adaKey, bobKey] = [await loadDeviceKey(ada.id), await loadDeviceKey(bob.id)];
    expect(adaKey?.seed).not.toEqual(bobKey?.seed);
  });

  it("signs a short password into the account when one is given", async () => {
    const entry = await createDeviceUser({
      name: "Ada",
      shortPassword: "2468",
      passwordOptions: CHEAP,
    });
    expect(entry.has_short_password).toBe(true);
    expect((await accountOf(entry))?.short_password_hash).toMatch(/^\$argon2id\$/);
  });

  it("refuses a blank name or a short password that is too short, storing nothing", async () => {
    await expect(createDeviceUser({ name: " " })).rejects.toThrow("Give the user a name.");
    await expect(
      createDeviceUser({ name: "Ada", shortPassword: "12", passwordOptions: CHEAP }),
    ).rejects.toThrow("Use at least 4 characters.");
  });
});

describe("unlockDeviceUser", () => {
  it("unlocks a user with no short password", async () => {
    const entry = await createDeviceUser({ name: "Ada" });
    expect(await unlockDeviceUser(entry, undefined)).toMatchObject({ status: "unlocked" });
  });

  it("asks for, checks and accepts a short password", async () => {
    const entry = await createDeviceUser({
      name: "Ada",
      shortPassword: "2468",
      passwordOptions: CHEAP,
    });
    expect(await unlockDeviceUser(entry, undefined)).toEqual({ status: "password_required" });
    expect(await unlockDeviceUser(entry, "1357")).toEqual({ status: "wrong_password" });
    expect(await unlockDeviceUser(entry, "2468")).toMatchObject({ status: "unlocked" });
  });

  it("goes by the account, not the cached flag", async () => {
    const entry = await createDeviceUser({
      name: "Ada",
      shortPassword: "2468",
      passwordOptions: CHEAP,
    });
    const cachedWrong = { ...entry, has_short_password: false };
    expect(await unlockDeviceUser(cachedWrong, undefined)).toEqual({ status: "password_required" });
  });

  it("says when this device holds no account for the user", async () => {
    const entry = await createDeviceUser({ name: "Ada" });
    const missing = { ...entry, id: fixedId(UserId, "missing") };
    expect(await unlockDeviceUser(missing, undefined)).toEqual({ status: "no_account" });
  });
});

describe("signUserChanges", () => {
  it("signs and appends changes with this device's key", async () => {
    const entry = await createDeviceUser({ name: "Ada" });
    const user = await loadUserDoc(entry.id);
    try {
      await signUserChanges(user.doc, entry.id, [{ change_type: "rename_user", name: "Ada L." }]);
      expect(readUserAccount(user.doc, entry.id)?.name).toBe("Ada L.");
    } finally {
      await user.dispose();
    }
  });

  it("refuses to sign without this device's key, appending nothing", async () => {
    const entry = await createDeviceUser({ name: "Ada" });
    await deleteDeviceKey(entry.id);
    const user = await loadUserDoc(entry.id);
    try {
      await expect(
        signUserChanges(user.doc, entry.id, [{ change_type: "rename_user", name: "Eve" }]),
      ).rejects.toThrow("This device has no key for this user");
      expect(readUserAccount(user.doc, entry.id)?.name).toBe("Ada");
    } finally {
      await user.dispose();
    }
  });
});

describe("describeThisDevice", () => {
  it.each([
    ["Mozilla/5.0 (X11; Linux aarch64; rv:128.0) Gecko/20100101 Firefox/128.0", "Firefox on Linux"],
    [
      "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15",
      "Safari on macOS",
    ],
    [
      "Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Mobile Safari/537.36",
      "Chrome on Android",
    ],
    ["curl/8", "A browser"],
  ])("names %s as %s", (agent, name) => {
    expect(describeThisDevice(agent)).toBe(name);
  });
});

describe("adoptDeviceUser", () => {
  const ADA = testUser("ada", "Ada");

  it("keeps an account from a server with a new key for this device, not yet on the account", async () => {
    const key = newDeviceKey(9_000);
    const entry = await adoptDeviceUser({
      user_id: ADA.user_id,
      key,
      doc: testUserDoc(ADA, [
        ADA.sign({
          change_type: "set_short_password",
          short_password_hash: ShortPasswordHash.type.assert(
            "$argon2id$v=19$m=64,t=1,p=1$AAAAAAAAAAAAAAAA$AAAAAAAAAAAAAAAA",
          ),
        }),
      ]),
      now: 9_000,
    });
    expect(entry).toEqual({
      id: ADA.user_id,
      name: "Ada",
      device_id: key.device_id,
      has_short_password: true,
      created_at: 9_000,
      last_used_at: 9_000,
    });
    expect((await loadDeviceKey(ADA.user_id))?.device_id).toBe(key.device_id);
    const user = await loadUserDoc(ADA.user_id);
    try {
      expect(readUserAccount(user.doc, ADA.user_id)?.devices.map((d) => d.device_id)).toEqual([
        ADA.device.key.device_id,
      ]);
      // Until another device approves it, this one cannot sign.
      await expect(
        signAccountChanges(user.doc, ADA.user_id, [{ change_type: "rename_user", name: "X" }]),
      ).rejects.toThrow("This device is not on the account yet");
    } finally {
      await user.dispose();
    }
  });

  it("refuses a document with no account, storing nothing", async () => {
    await expect(
      adoptDeviceUser({ user_id: ADA.user_id, key: newDeviceKey(), doc: new Y.Doc() }),
    ).rejects.toThrow("The server's copy holds no account.");
    expect(await loadDeviceKey(ADA.user_id)).toBeUndefined();
  });
});

describe("signAccountChanges", () => {
  it("signs without storing", async () => {
    const entry = await createDeviceUser({ name: "Ada" });
    const user = await loadUserDoc(entry.id);
    try {
      const entries = await signAccountChanges(user.doc, entry.id, [
        { change_type: "rename_user", name: "Ada L." },
      ]);
      expect(entries).toHaveLength(1);
      expect(readUserAccount(user.doc, entry.id)?.name).toBe("Ada");
    } finally {
      await user.dispose();
    }
  });
});

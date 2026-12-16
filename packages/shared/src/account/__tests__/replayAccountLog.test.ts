import { describe, expect, it } from "vitest";
import { ShortPasswordHash } from "../../crypto/shortPassword.ts";
import { testDevice, testUser } from "../../fixtures/account.ts";
import { DeviceId, ServerUrl, Username } from "../../types/account.ts";
import { fixedId } from "../../types/ids.ts";
import { UserId } from "../../types/recipeBook.ts";
import { signWithDeviceKey } from "../../crypto/deviceKeys.ts";
import {
  ACCOUNT_ENTRY_CONTEXT,
  accountEntryId,
  signAccountEntry,
  type SignedAccountEntry,
} from "../accountEntry.ts";
import { replayAccountLog } from "../replayAccountLog.ts";

const server = ServerUrl.type.assert("https://sync.example.com");
const passkey = {
  credential_id: "Y3JlZA",
  public_key: "cGs",
  algorithm: -7,
  rp_id: "example.com",
  name: "Phone",
  added_at: 3,
};

describe("replayAccountLog", () => {
  it("derives the account from its genesis", () => {
    const user = testUser("u1", "Ada");
    const { account, accepted, rejected } = replayAccountLog(user.user_id, [user.genesis]);
    expect(rejected).toEqual([]);
    expect(accepted).toEqual([user.genesis.entry_id]);
    expect(account).toEqual({
      id: user.user_id,
      name: "Ada",
      created_at: 1_500,
      updated_at: 1_500,
      devices: [user.device.key],
      known_device_ids: [user.device.key.device_id],
      servers: [],
      passkeys: [],
    });
  });

  it("applies every kind of change in order", () => {
    const user = testUser("u1", "Ada");
    const tablet = testDevice("tablet", 2);
    const entries = [
      user.genesis,
      user.sign({ change_type: "rename_user", name: "Ada L." }),
      user.sign({ change_type: "add_device", device: tablet.key }),
      user.sign({ change_type: "set_username", username: Username.type.assert("ada") }),
      user.sign({ change_type: "link_server", server }),
      user.sign({ change_type: "add_passkey", passkey }, tablet),
      user.sign({
        change_type: "set_short_password",
        short_password_hash: ShortPasswordHash.type.assert(
          "$argon2id$v=19$m=64,t=1,p=1$AAAAAAAAAAAAAAAAAAAAAA$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
        ),
      }),
    ];
    const { account, rejected } = replayAccountLog(user.user_id, entries);
    expect(rejected).toEqual([]);
    expect(account).toMatchObject({
      name: "Ada L.",
      username: "ada",
      servers: [server],
      passkeys: [passkey],
      known_device_ids: [user.device.key.device_id, tablet.key.device_id],
    });
    expect(account?.short_password_hash).toMatch(/^\$argon2id/);
  });

  it("unlinks servers, removes passkeys and devices", () => {
    const user = testUser("u1", "Ada");
    const tablet = testDevice("tablet", 2);
    const { account, rejected } = replayAccountLog(user.user_id, [
      user.genesis,
      user.sign({ change_type: "add_device", device: tablet.key }),
      user.sign({ change_type: "link_server", server }),
      user.sign({ change_type: "add_passkey", passkey }),
      user.sign({ change_type: "unlink_server", server }),
      user.sign({ change_type: "remove_passkey", credential_id: passkey.credential_id }),
      user.sign({ change_type: "remove_device", device_id: user.device.key.device_id }, tablet),
    ]);
    expect(rejected).toEqual([]);
    expect(account).toMatchObject({
      servers: [],
      passkeys: [],
      known_device_ids: [tablet.key.device_id],
    });
  });

  it("rejects an entry from a device that is not on the account", () => {
    const user = testUser("u1", "Ada");
    const stranger = testDevice("stranger", 9);
    const forged = user.sign({ change_type: "rename_user", name: "Mallory" }, stranger);
    const { account, rejected } = replayAccountLog(user.user_id, [user.genesis, forged]);
    expect(account?.name).toBe("Ada");
    expect(rejected).toEqual([
      {
        index: 1,
        entry_id: forged.entry_id,
        reason: `device ${stranger.key.device_id} is not on the account`,
      },
    ]);
  });

  it("rejects an entry whose signature was made by another key under a known device id", () => {
    const user = testUser("u1", "Ada");
    const impostor = testDevice("impostor", 9);
    const forged = signAccountEntry({
      user_id: user.user_id,
      device_id: user.device.key.device_id,
      secret_key: impostor.secret_key,
      change: { change_type: "link_server", server },
    });
    const { rejected } = replayAccountLog(user.user_id, [user.genesis, forged]);
    expect(rejected.map((r) => r.reason)).toEqual(["bad signature"]);
  });

  it("rejects a payload that was edited after signing", () => {
    const user = testUser("u1", "Ada");
    const entry = user.sign({ change_type: "rename_user", name: "Ada" });
    const tampered = {
      ...entry,
      payload: entry.payload.replace("Ada", "Eve"),
    } as const satisfies SignedAccountEntry;
    const { rejected } = replayAccountLog(user.user_id, [user.genesis, tampered]);
    expect(rejected.map((r) => r.reason)).toEqual(["entry_id does not match the payload"]);
  });

  it("rejects an entry signed for another user", () => {
    const ada = testUser("u1", "Ada");
    const bob = testUser("u2", "Bob", ada.device);
    const { rejected } = replayAccountLog(ada.user_id, [
      ada.genesis,
      bob.sign({ change_type: "rename_user", name: "X" }),
    ]);
    expect(rejected.map((r) => r.reason)).toEqual([`signed for user ${bob.user_id}`]);
  });

  it("requires the log to start with a self-signed create_user", () => {
    const user = testUser("u1", "Ada");
    const other = testDevice("other", 3);
    const notSelfSigned = signAccountEntry({
      user_id: user.user_id,
      device_id: other.key.device_id,
      secret_key: other.secret_key,
      change: { change_type: "create_user", name: "Ada", device: user.device.key },
    });
    const rename = user.sign({ change_type: "rename_user", name: "B" });
    const { account, rejected } = replayAccountLog(user.user_id, [rename, notSelfSigned]);
    expect(account).toBeUndefined();
    expect(rejected.map((r) => r.reason)).toEqual([
      "the log must start with create_user",
      "create_user must be signed by the device it adds",
    ]);
  });

  it("refuses a second create_user", () => {
    const user = testUser("u1", "Ada");
    const again = user.sign({ change_type: "create_user", name: "Again", device: user.device.key });
    const { account, rejected } = replayAccountLog(user.user_id, [user.genesis, again]);
    expect(account?.name).toBe("Ada");
    expect(rejected.map((r) => r.reason)).toEqual(["the account already exists"]);
  });

  it("will not remove the last device", () => {
    const user = testUser("u1", "Ada");
    const { account, rejected } = replayAccountLog(user.user_id, [
      user.genesis,
      user.sign({ change_type: "remove_device", device_id: user.device.key.device_id }),
    ]);
    expect(account?.devices).toHaveLength(1);
    expect(rejected.map((r) => r.reason)).toEqual(["the last device cannot be removed"]);
  });

  it("stops accepting a device's entries once it is removed", () => {
    const user = testUser("u1", "Ada");
    const tablet = testDevice("tablet", 2);
    const { account, rejected } = replayAccountLog(user.user_id, [
      user.genesis,
      user.sign({ change_type: "add_device", device: tablet.key }),
      user.sign({ change_type: "remove_device", device_id: tablet.key.device_id }),
      user.sign({ change_type: "rename_user", name: "Late" }, tablet),
    ]);
    expect(account?.name).toBe("Ada");
    expect(rejected.map((r) => r.reason)).toEqual([
      `device ${tablet.key.device_id} is not on the account`,
    ]);
  });

  it("rejects adding a device or passkey twice, and removing ones that are absent", () => {
    const user = testUser("u1", "Ada");
    const { rejected } = replayAccountLog(user.user_id, [
      user.genesis,
      user.sign({ change_type: "add_device", device: user.device.key }),
      user.sign({ change_type: "add_passkey", passkey }),
      user.sign({ change_type: "add_passkey", passkey }),
      user.sign({ change_type: "remove_passkey", credential_id: "bm9uZQ" }),
      user.sign({ change_type: "remove_device", device_id: fixedId(DeviceId, "missing") }),
    ]);
    expect(rejected.map((r) => r.reason)).toEqual([
      `device ${user.device.key.device_id} is already on the account`,
      "the passkey is already on the account",
      "the passkey is not on the account",
      `device ${fixedId(DeviceId, "missing")} is not on the account`,
    ]);
  });

  it("skips a repeated entry without rejecting it", () => {
    const user = testUser("u1", "Ada");
    const rename = user.sign({ change_type: "rename_user", name: "B" });
    const { accepted, rejected } = replayAccountLog(user.user_id, [user.genesis, rename, rename]);
    expect(accepted).toEqual([user.genesis.entry_id, rename.entry_id]);
    expect(rejected).toEqual([]);
  });

  it("rejects values that are not signed entries without failing", () => {
    const user = testUser("u1", "Ada");
    const { account, rejected } = replayAccountLog(user.user_id, [42, user.genesis]);
    expect(account?.name).toBe("Ada");
    expect(rejected).toHaveLength(1);
    expect(rejected[0]?.index).toBe(0);
  });

  it("rejects a signed payload or entry that carries keys it does not declare", () => {
    const user = testUser("u1", "Ada");
    const rename = user.sign({ change_type: "rename_user", name: "B" });
    const extra = JSON.stringify({ ...JSON.parse(rename.payload), grants_admin: true });
    const signedExtra = {
      entry_id: accountEntryId(extra),
      payload: extra,
      signature: signWithDeviceKey(user.device.secret_key, extra, ACCOUNT_ENTRY_CONTEXT),
    } as const satisfies SignedAccountEntry;
    const wrapped = { ...user.sign({ change_type: "rename_user", name: "C" }), note: "x" };
    const { account, rejected } = replayAccountLog(user.user_id, [
      user.genesis,
      signedExtra,
      wrapped,
    ]);
    expect(account?.name).toBe("Ada");
    expect(rejected.map((r) => r.index)).toEqual([1, 2]);
    expect(rejected[0]?.reason).toContain("grants_admin");
  });

  it("does not let another user id be smuggled in", () => {
    expect(
      replayAccountLog(fixedId(UserId, "nobody"), [testUser("u1", "Ada").genesis]).account,
    ).toBeUndefined();
  });
});

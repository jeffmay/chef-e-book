import type { ReadonlyDeep } from "type-fest";
import * as Y from "yjs";
import {
  signAccountEntry,
  type AccountChange,
  type SignedAccountEntry,
} from "../account/accountEntry.ts";
import { appendAccountEntries } from "../account/userDoc.ts";
import {
  DEVICE_KEY_ALGORITHM,
  DEVICE_KEY_SEED_BYTES,
  deviceKeyPairFromSeed,
} from "../crypto/deviceKeys.ts";
import { DeviceId, type DeviceKey } from "../types/account.ts";
import { fixedId } from "../types/ids.ts";
import { UserId } from "../types/recipeBook.ts";

/** A device with a deterministic key, for tests. Never use these keys for anything real. */
export type TestDevice = {
  key: DeviceKey;
  secret_key: Uint8Array;
};

/** A device whose key is derived from `seedByte` repeated, so tests get the same key every run. */
export function testDevice(name: string, seedByte: number, addedAt = 1_000): TestDevice {
  const seed = new Uint8Array(DEVICE_KEY_SEED_BYTES).fill(seedByte);
  const pair = deviceKeyPairFromSeed(seed);
  return {
    key: {
      device_id: fixedId(DeviceId, `dev-${name}`),
      name,
      algorithm: DEVICE_KEY_ALGORITHM,
      public_key: pair.public_key,
      added_at: addedAt,
    },
    secret_key: pair.secret_key,
  };
}

/** A user whose account can be grown entry by entry with {@link TestUser.sign}. */
export type TestUser = {
  user_id: UserId;
  device: TestDevice;
  /** The `create_user` entry. */
  genesis: SignedAccountEntry;
  /** Signs a change with `device` (the user's first device unless another is given). */
  sign: (
    change: ReadonlyDeep<AccountChange>,
    device?: TestDevice,
    signedAt?: number,
  ) => SignedAccountEntry;
};

export function testUser(
  id: string,
  name: string,
  device: TestDevice = testDevice(id, 1),
): TestUser {
  const userId = fixedId(UserId, id);
  let clock = 2_000;
  const sign = (change: ReadonlyDeep<AccountChange>, by: TestDevice = device, signedAt?: number) =>
    signAccountEntry({
      user_id: userId,
      device_id: by.key.device_id,
      secret_key: by.secret_key,
      change,
      signed_at: signedAt ?? clock++,
    });
  const genesis = sign({ change_type: "create_user", name, device: device.key }, device, 1_500);
  return { user_id: userId, device, genesis, sign };
}

/** A user document holding `entries` (the genesis first unless `withGenesis` is false). */
export function testUserDoc(
  user: TestUser,
  entries: readonly SignedAccountEntry[] = [],
  withGenesis = true,
): Y.Doc {
  const doc = new Y.Doc();
  appendAccountEntries(doc, withGenesis ? [user.genesis, ...entries] : [...entries]);
  return doc;
}

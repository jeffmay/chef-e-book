import { DeviceId, fixedId, UserId } from "@recipe-book/shared";
import { IDBFactory } from "fake-indexeddb";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  DEVICE_KEY_DATABASE,
  deleteDeviceKey,
  loadDeviceKey,
  saveDeviceKey,
} from "../deviceKeyStore.ts";

const ada = fixedId(UserId, "ada");
const device = fixedId(DeviceId, "dev-ada");
const seed = new Uint8Array(32).fill(7);

afterEach(() => vi.restoreAllMocks());

describe("device key store", () => {
  it("saves, loads and deletes a user's seed", async () => {
    const factory = new IDBFactory();
    expect(await loadDeviceKey(ada, factory)).toBeUndefined();
    await saveDeviceKey(ada, { device_id: device, seed }, factory);
    expect(await loadDeviceKey(ada, factory)).toEqual({ device_id: device, seed });
    await deleteDeviceKey(ada, factory);
    expect(await loadDeviceKey(ada, factory)).toBeUndefined();
  });

  it("refuses to save a seed of the wrong length", async () => {
    await expect(
      saveDeviceKey(ada, { device_id: device, seed: new Uint8Array(31) }, new IDBFactory()),
    ).rejects.toThrow("A device key seed is 32 bytes, not 31.");
  });

  it("never uses an unreadable or mismatched stored key", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const factory = new IDBFactory();
    await saveDeviceKey(ada, { device_id: device, seed }, factory);
    // Overwrite it behind the store's back with something it did not write.
    await new Promise<void>((resolve, reject) => {
      const open = factory.open(DEVICE_KEY_DATABASE, 1);
      open.onsuccess = () => {
        const tx = open.result.transaction("keys", "readwrite");
        tx.objectStore("keys").put({ user_id: ada, device_id: device, seed: "c2hvcnQ" });
        tx.oncomplete = () => {
          open.result.close();
          resolve();
        };
        tx.onerror = () => reject(tx.error);
      };
    });
    expect(await loadDeviceKey(ada, factory)).toBeUndefined();
  });
});

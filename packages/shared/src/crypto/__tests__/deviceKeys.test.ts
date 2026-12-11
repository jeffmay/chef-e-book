import { describe, expect, it } from "vitest";
import {
  DEVICE_KEY_SEED_BYTES,
  deviceKeyPairFromSeed,
  generateDeviceKeySeed,
  signWithDeviceKey,
  verifyDeviceSignature,
} from "../deviceKeys.ts";

const seed = new Uint8Array(DEVICE_KEY_SEED_BYTES).fill(7);

describe("device keys", () => {
  it("derives the same key pair from the same seed", () => {
    expect(deviceKeyPairFromSeed(seed).public_key).toBe(deviceKeyPairFromSeed(seed).public_key);
  });

  it("generates a fresh 32-byte seed each time", () => {
    const a = generateDeviceKeySeed();
    expect(a).toHaveLength(DEVICE_KEY_SEED_BYTES);
    expect(a).not.toEqual(generateDeviceKeySeed());
  });

  it("refuses a seed of the wrong size", () => {
    expect(() => deviceKeyPairFromSeed(new Uint8Array(16))).toThrow("32 bytes, not 16");
  });

  it("verifies its own signature only for the same message and context", () => {
    const { public_key, secret_key } = deviceKeyPairFromSeed(seed);
    const sig = signWithDeviceKey(secret_key, "hello", "ctx-a");
    expect(verifyDeviceSignature(public_key, "hello", sig, "ctx-a")).toBe(true);
    expect(verifyDeviceSignature(public_key, "hellO", sig, "ctx-a")).toBe(false);
    expect(verifyDeviceSignature(public_key, "hello", sig, "ctx-b")).toBe(false);
  });

  it("does not verify another device's signature", () => {
    const mine = deviceKeyPairFromSeed(seed);
    const theirs = deviceKeyPairFromSeed(new Uint8Array(DEVICE_KEY_SEED_BYTES).fill(8));
    const sig = signWithDeviceKey(theirs.secret_key, "hello", "ctx");
    expect(verifyDeviceSignature(mine.public_key, "hello", sig, "ctx")).toBe(false);
  });

  it("returns false rather than throwing for malformed keys and signatures", () => {
    const { public_key } = deviceKeyPairFromSeed(seed);
    expect(verifyDeviceSignature("not+base64", "m", "AAAA", "c")).toBe(false);
    expect(verifyDeviceSignature(public_key, "m", "AAAA", "c")).toBe(false);
  });
});

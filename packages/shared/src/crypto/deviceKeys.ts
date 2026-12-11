import { ml_dsa87 } from "@noble/post-quantum/ml-dsa.js";
import { randomBytes } from "@noble/hashes/utils.js";
import { fromBase64Url, toBase64Url } from "./base64.ts";

/**
 * The signature algorithm of a device key. ML-DSA-87 (FIPS 204, NIST category 5) because device
 * keys are long-lived: they sign account changes that every replica keeps checking for years.
 */
export const DEVICE_KEY_ALGORITHM = "ML-DSA-87" as const;

/** The size of the secret a device keeps. Its key pair is derived from it. */
export const DEVICE_KEY_SEED_BYTES = 32;

export type DeviceKeyPair = {
  /** base64url ML-DSA-87 public key, as it is published in the account log. */
  public_key: string;
  secret_key: Uint8Array;
};

/**
 * A fresh device secret. The device keeps only these 32 bytes and re-derives the key pair with
 * {@link deviceKeyPairFromSeed}, so the secret it stores is small and the key never changes.
 */
export function generateDeviceKeySeed(): Uint8Array {
  return randomBytes(DEVICE_KEY_SEED_BYTES);
}

export function deviceKeyPairFromSeed(seed: Uint8Array): DeviceKeyPair {
  if (seed.length !== DEVICE_KEY_SEED_BYTES) {
    throw new Error(`A device key seed is ${DEVICE_KEY_SEED_BYTES} bytes, not ${seed.length}`);
  }
  const { publicKey, secretKey } = ml_dsa87.keygen(seed);
  return { public_key: toBase64Url(publicKey), secret_key: secretKey };
}

const encoder = new TextEncoder();

/**
 * Signs `message` with a device key. `context` separates kinds of signed message (FIPS 204 §5.2),
 * so a signature made for one purpose can never be accepted for another.
 */
export function signWithDeviceKey(secretKey: Uint8Array, message: string, context: string): string {
  return toBase64Url(
    ml_dsa87.sign(encoder.encode(message), secretKey, { context: encoder.encode(context) }),
  );
}

/** Whether `signature` is a device key's signature of `message` in `context`. Never throws. */
export function verifyDeviceSignature(
  publicKey: string,
  message: string,
  signature: string,
  context: string,
): boolean {
  try {
    const key = fromBase64Url(publicKey);
    const sig = fromBase64Url(signature);
    if (key.length !== ml_dsa87.lengths.publicKey || sig.length !== ml_dsa87.lengths.signature) {
      return false;
    }
    return ml_dsa87.verify(sig, encoder.encode(message), key, {
      context: encoder.encode(context),
    });
  } catch {
    return false;
  }
}

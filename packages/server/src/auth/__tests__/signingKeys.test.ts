import { describe, expect, it } from "vitest";
import { LocalMemoryStore } from "../../storage/localMemory.ts";
import { loadSigningKeys, signingKeyOptions, SigningKeyRing } from "../signingKeys.ts";

const DAY = 24 * 60 * 60 * 1000;
const options = { rotate_after_ms: 90 * DAY, retain_after_rotation_ms: 2 * DAY };

describe("loadSigningKeys", () => {
  it("makes a key on a new server and keeps it", async () => {
    const store = new LocalMemoryStore();
    const first = await loadSigningKeys(store, { ...options, now: 1_000 });
    const again = await loadSigningKeys(store, { ...options, now: 2_000 });
    expect(first.keys).toHaveLength(1);
    expect(again.current().kid).toBe(first.current().kid);
    expect(again.current().public_key).toEqual(first.current().public_key);
  });

  it("rotates once the newest key is too old, keeping the old one to check its tokens", async () => {
    const store = new LocalMemoryStore();
    const first = await loadSigningKeys(store, { ...options, now: 0 });
    const rotated = await loadSigningKeys(store, { ...options, now: 90 * DAY });
    expect(rotated.keys).toHaveLength(2);
    expect(rotated.current().kid).not.toBe(first.current().kid);
    expect(rotated.find(first.current().kid)).toBeDefined();
  });

  it("drops a retired key once its tokens can no longer be valid", async () => {
    const store = new LocalMemoryStore();
    const first = await loadSigningKeys(store, { ...options, now: 0 });
    await loadSigningKeys(store, { ...options, now: 90 * DAY });
    const later = await loadSigningKeys(store, { ...options, now: 92 * DAY });
    expect(later.keys).toHaveLength(1);
    expect(later.find(first.current().kid)).toBeUndefined();
  });

  it.each([
    ["the wrong shape", '{"keys":[{"kid":1}]}'],
    ["not JSON", '{"keys":['],
    ["a seed that is not base64url", '{"keys":[{"kid":"k","seed":"no/pe","created_at":0}]}'],
    ["a seed of the wrong length", '{"keys":[{"kid":"k","seed":"AAAA","created_at":0}]}'],
  ])("refuses to replace keys it cannot read: %s", async (_, stored) => {
    const store = new LocalMemoryStore();
    await store.save("token-signing-keys", new TextEncoder().encode(stored));
    await expect(loadSigningKeys(store, options)).rejects.toThrow(
      "stored token signing keys are invalid",
    );
    expect(await store.load("token-signing-keys")).toEqual(new TextEncoder().encode(stored));
  });

  it("refuses stored bytes that are not UTF-8", async () => {
    const store = new LocalMemoryStore();
    await store.save("token-signing-keys", new Uint8Array([0xff, 0xfe]));
    await expect(loadSigningKeys(store, options)).rejects.toThrow(
      "stored token signing keys are invalid",
    );
  });

  it("derives rotation settings from the configuration", () => {
    expect(signingKeyOptions(90, 3600)).toEqual({
      rotate_after_ms: 90 * DAY,
      retain_after_rotation_ms: 3600 * 1000 + DAY,
    });
  });
});

describe("SigningKeyRing", () => {
  it("publishes ML-DSA-65 public keys in AKP JWK form", () => {
    const ring = SigningKeyRing.generate();
    const [jwk] = ring.jwks().keys;
    expect(jwk).toMatchObject({
      kty: "AKP",
      alg: "ML-DSA-65",
      use: "sig",
      kid: ring.current().kid,
    });
    expect(jwk?.pub).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(JSON.stringify(ring.jwks())).not.toContain("priv");
  });

  it("refuses to be empty", () => {
    expect(() => new SigningKeyRing([])).toThrow("at least one key");
  });
});

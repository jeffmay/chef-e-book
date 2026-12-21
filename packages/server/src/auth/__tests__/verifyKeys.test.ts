import { toBase64Url } from "@recipe-book/shared";
import { describe, expect, it, vi } from "vitest";
import { LocalMemoryStore } from "../../storage/localMemory.ts";
import type { DocumentStore } from "../../storage/types.ts";
import {
  loadAndPublishSigningKeys,
  loadSigningKeys,
  publishVerifyKeys,
  SigningKeyRing,
} from "../signingKeys.ts";
import {
  createVerifyKeyReader,
  PUBLIC_KEYS_STORE_KEY,
  readVerifyKeys,
  VerifyKeyRing,
} from "../verifyKeys.ts";

const DAY = 24 * 60 * 60 * 1000;
const options = { rotate_after_ms: 90 * DAY, retain_after_rotation_ms: 2 * DAY };

const text = (bytes: Uint8Array | null | undefined) => new TextDecoder().decode(bytes ?? undefined);

/** A store that counts reads of the public keys. */
function countingStore(inner: DocumentStore = new LocalMemoryStore()) {
  const counter = { loads: 0, fail: false };
  const store: DocumentStore = {
    load: async (key) => {
      counter.loads++;
      if (counter.fail) throw new Error("store is down");
      return inner.load(key);
    },
    loadVersioned: (key) => inner.loadVersioned(key),
    save: (key, data) => inner.save(key, data),
    saveIfAbsent: (key, data) => inner.saveIfAbsent(key, data),
    saveIfVersion: (key, data, version) => inner.saveIfVersion(key, data, version),
    delete: (key) => inner.delete(key),
  };
  return { store, inner, counter };
}

describe("VerifyKeyRing", () => {
  it("finds a key by id, lists the newest first, and publishes JWKs", () => {
    const signing = SigningKeyRing.generate(1_000);
    const [key] = signing.keys;
    const ring = new VerifyKeyRing(
      signing.keys.map(({ kid, public_key, created_at }) => ({ kid, public_key, created_at })),
    );
    expect(ring.find(key?.kid ?? "")?.public_key).toEqual(key?.public_key);
    expect(ring.find("nope")).toBeUndefined();
    expect(ring.jwks().keys).toEqual([
      expect.objectContaining({ kty: "AKP", alg: "ML-DSA-65", kid: key?.kid }),
    ]);
  });

  it("may be empty: nothing is published yet", () => {
    expect(new VerifyKeyRing([]).keys).toEqual([]);
  });

  it("is what a signing ring is, so the same jwks come from either", () => {
    const signing = SigningKeyRing.generate(1_000);
    expect(signing).toBeInstanceOf(VerifyKeyRing);
    expect(signing.jwks().keys).toHaveLength(1);
  });
});

describe("publishing the public keys", () => {
  it("publishes only public keys, and never a seed or secret", async () => {
    const keyStore = new LocalMemoryStore();
    const publicStore = new LocalMemoryStore();
    await loadAndPublishSigningKeys(keyStore, publicStore, { ...options, now: 1_000 });

    const published = text(await publicStore.load(PUBLIC_KEYS_STORE_KEY));
    const seeds: { keys: { seed: string }[] } = JSON.parse(
      text(await keyStore.load("token-signing-keys")),
    );
    expect(seeds.keys).toHaveLength(1);
    for (const { seed } of seeds.keys) expect(published).not.toContain(seed);
    expect(Object.keys(JSON.parse(published).keys[0]).sort()).toEqual([
      "created_at",
      "kid",
      "public_key",
    ]);
  });

  it("is read back as a ring that checks what the signing ring signs", async () => {
    const keyStore = new LocalMemoryStore();
    const publicStore = new LocalMemoryStore();
    const signing = await loadAndPublishSigningKeys(keyStore, publicStore, {
      ...options,
      now: 1_000,
    });
    const read = await readVerifyKeys(publicStore);
    expect(read.keys.map((k) => k.kid)).toEqual(signing.keys.map((k) => k.kid));
    expect(read.keys[0]?.public_key).toEqual(signing.current().public_key);
  });

  it("publishes a new key on rotation, keeping the old one while its tokens can live", async () => {
    const keyStore = new LocalMemoryStore();
    const publicStore = new LocalMemoryStore();
    const first = await loadAndPublishSigningKeys(keyStore, publicStore, { ...options, now: 0 });
    const rotated = await loadAndPublishSigningKeys(keyStore, publicStore, {
      ...options,
      now: 90 * DAY,
    });
    const read = await readVerifyKeys(publicStore);
    expect(read.keys.map((k) => k.kid)).toEqual([rotated.current().kid, first.current().kid]);

    const later = await loadAndPublishSigningKeys(keyStore, publicStore, {
      ...options,
      now: 92 * DAY,
    });
    expect((await readVerifyKeys(publicStore)).keys.map((k) => k.kid)).toEqual([
      later.current().kid,
    ]);
  });

  it("writes nothing when nothing changed", async () => {
    const keyStore = new LocalMemoryStore();
    const { store, inner } = countingStore();
    const saves = vi.spyOn(inner, "saveIfVersion");
    const ring = await loadSigningKeys(keyStore, { ...options, now: 1_000 });
    await publishVerifyKeys(store, ring, { ...options, now: 1_000 });
    await publishVerifyKeys(store, ring, { ...options, now: 2_000 });
    expect(saves).not.toHaveBeenCalled();
  });

  it("never lets an instance holding an older ring remove a newer key", async () => {
    const keyStore = new LocalMemoryStore();
    const publicStore = new LocalMemoryStore();
    const old = await loadAndPublishSigningKeys(keyStore, publicStore, { ...options, now: 0 });
    const rotated = await loadAndPublishSigningKeys(keyStore, publicStore, {
      ...options,
      now: 90 * DAY,
    });
    // An instance that loaded before the rotation publishes late
    await publishVerifyKeys(publicStore, old, { ...options, now: 90 * DAY + 1_000 });
    expect((await readVerifyKeys(publicStore)).keys.map((k) => k.kid)).toEqual([
      rotated.current().kid,
      old.current().kid,
    ]);
  });

  it("converges when several instances publish at once", async () => {
    const publicStore = new LocalMemoryStore();
    const rings = Array.from({ length: 6 }, (_, i) => SigningKeyRing.generate(1_000 + i));
    await Promise.all(
      rings.map((ring) => publishVerifyKeys(publicStore, ring, { ...options, now: 2_000 })),
    );
    const kids = (await readVerifyKeys(publicStore)).keys.map((k) => k.kid).sort();
    expect(kids).toEqual(rings.map((r) => r.current().kid).sort());
  });

  it("refuses to overwrite published keys it cannot read", async () => {
    const publicStore = new LocalMemoryStore();
    await publicStore.save(PUBLIC_KEYS_STORE_KEY, new TextEncoder().encode("{"));
    await expect(
      publishVerifyKeys(publicStore, SigningKeyRing.generate(1), options),
    ).rejects.toThrow("published token public keys are invalid");
    expect(text(await publicStore.load(PUBLIC_KEYS_STORE_KEY))).toBe("{");
  });
});

describe("readVerifyKeys", () => {
  it("reads nothing published as an empty ring", async () => {
    expect((await readVerifyKeys(new LocalMemoryStore())).keys).toEqual([]);
  });

  it.each([
    ["not JSON", "{"],
    ["the wrong shape", '{"keys":[{"kid":1}]}'],
    [
      "a key of the wrong length",
      JSON.stringify({
        keys: [{ kid: "k", public_key: toBase64Url(new Uint8Array(5)), created_at: 1 }],
      }),
    ],
  ])("refuses published keys that are %s", async (_, stored) => {
    const store = new LocalMemoryStore();
    await store.save(PUBLIC_KEYS_STORE_KEY, new TextEncoder().encode(stored));
    await expect(readVerifyKeys(store)).rejects.toThrow("published token public keys are invalid");
  });
});

describe("createVerifyKeyReader", () => {
  async function published(now = 1_000) {
    const counting = countingStore();
    const ring = SigningKeyRing.generate(now);
    await publishVerifyKeys(counting.inner, ring, { ...options, now });
    return { ...counting, ring };
  }

  it("reads once and serves the cache until the TTL passes", async () => {
    const { store, counter, ring } = await published();
    const clock = { now: 0 };
    const reader = createVerifyKeyReader(store, { now: () => clock.now, ttl_ms: 60_000 });

    expect((await reader.ring()).find(ring.current().kid)).toBeDefined();
    clock.now = 59_000;
    await reader.ring();
    expect(counter.loads).toBe(1);
    clock.now = 61_000;
    await reader.ring();
    expect(counter.loads).toBe(2);
  });

  it("shares one read between requests that arrive while it is out", async () => {
    const { store, counter } = await published();
    const reader = createVerifyKeyReader(store);
    await Promise.all([reader.ring(), reader.ring(), reader.ring()]);
    expect(counter.loads).toBe(1);
  });

  it("picks up a key published after the last read when asked to reload", async () => {
    const { store, inner, counter, ring } = await published();
    const clock = { now: 0 };
    const reader = createVerifyKeyReader(store, { now: () => clock.now, min_reload_ms: 5_000 });
    await reader.ring();

    const newer = SigningKeyRing.generate(2_000);
    await publishVerifyKeys(inner, newer, { ...options, now: 2_000 });
    clock.now = 10_000;
    const reloaded = await reader.reload();

    expect(counter.loads).toBe(2);
    expect(reloaded.keys.map((k) => k.kid).sort()).toEqual(
      [ring.current().kid, newer.current().kid].sort(),
    );
    // And the cache now has it, without another read
    expect((await reader.ring()).find(newer.current().kid)).toBeDefined();
    expect(counter.loads).toBe(2);
  });

  it("does not reload more than once in the minimum interval, however many forged keys arrive", async () => {
    const { store, counter } = await published();
    const clock = { now: 0 };
    const reader = createVerifyKeyReader(store, { now: () => clock.now, min_reload_ms: 5_000 });
    await reader.ring();
    clock.now = 1_000;
    for (let i = 0; i < 20; i++) await reader.reload();
    expect(counter.loads).toBe(1);
    clock.now = 6_000;
    await reader.reload();
    expect(counter.loads).toBe(2);
  });

  it("keeps serving the keys it has when the store fails, and tries again after a short wait", async () => {
    const { store, counter, ring } = await published();
    const clock = { now: 0 };
    const reader = createVerifyKeyReader(store, {
      now: () => clock.now,
      ttl_ms: 60_000,
      min_reload_ms: 5_000,
    });
    await reader.ring();
    counter.fail = true;
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);

    clock.now = 61_000;
    expect((await reader.ring()).find(ring.current().kid)).toBeDefined();
    expect(log).toHaveBeenCalledTimes(1);
    // The failure is not retried on every request
    await reader.ring();
    expect(counter.loads).toBe(2);
    // After the short wait it reads again, and recovers
    counter.fail = false;
    clock.now = 67_000;
    await reader.ring();
    expect(counter.loads).toBe(3);
    log.mockRestore();
  });

  it("throws when the store fails and nothing is cached", async () => {
    const { store, counter } = await published();
    counter.fail = true;
    await expect(createVerifyKeyReader(store).ring()).rejects.toThrow("store is down");
  });

  it("reads nothing published as no keys, so every token is refused until the Node side publishes", async () => {
    const reader = createVerifyKeyReader(new LocalMemoryStore());
    expect((await reader.ring()).keys).toEqual([]);
  });
});

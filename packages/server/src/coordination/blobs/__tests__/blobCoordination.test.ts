import { describe, expect, it, vi } from "vitest";
import { FakeBlobs } from "../../../testing/fakeBlobs.ts";
import { jsonCodec } from "../../codec.ts";
import { BlobKeyedLock, LockTimeoutError } from "../blobKeyedLock.ts";
import { createBlobCoordination } from "../blobCoordination.ts";
import { createBlobsVersionedStore } from "../versionedStore.ts";

const tick = (ms = 1) => new Promise((resolve) => setTimeout(resolve, ms));
const textCodec = jsonCodec((value) => (typeof value === "string" ? value : undefined));

/** Several "instances" (functions) that share one Blobs service, and a clock they all read. */
function instances(count: number, blobs = new FakeBlobs({ yields: 2 })) {
  const clock = { now: 1_000_000 };
  const store = createBlobsVersionedStore(blobs);
  const made = Array.from({ length: count }, () =>
    createBlobCoordination(store, { now: () => clock.now, lock: { pollMs: 1 } }),
  );
  return { blobs, clock, store, made };
}

describe("BlobKeyedLock across instances", () => {
  it("keeps instances from running the same key's work together", async () => {
    const { made } = instances(3);
    let saved = 0;
    let inside = 0;
    let overlapped = false;
    await Promise.all(
      Array.from({ length: 12 }, (_, i) =>
        made[i % made.length]?.locks("users").run("ada", async () => {
          inside++;
          overlapped ||= inside > 1;
          const read = saved;
          await tick();
          saved = read + 1;
          inside--;
        }),
      ),
    );
    expect(overlapped).toBe(false);
    expect(saved).toBe(12);
  });

  it("lets different keys, and different namespaces, run together", async () => {
    const { made } = instances(2);
    const [a, b] = made;
    const log: string[] = [];
    const work = (name: string) => async () => {
      log.push(`start ${name}`);
      await tick(5);
      log.push(`end ${name}`);
    };
    await Promise.all([
      a?.locks("users").run("k", work("a")),
      b?.locks("users").run("other", work("b")),
      b?.locks("books").run("k", work("c")),
    ]);
    expect(log.slice(0, 3)).toEqual(["start a", "start b", "start c"]);
  });

  it("frees a key when the instance holding it crashed, once its lease has run out", async () => {
    const { made, clock, blobs } = instances(2);
    const [a, b] = made;
    // `a` takes the lease and never lets go, as if it died: stop its renewals and release
    const hung = a?.locks("users").run("ada", () => new Promise<never>(() => {}));
    await tick(5);
    expect(blobs.entries.size).toBe(1);
    let ran = false;
    const waiting = b?.locks("users").run("ada", async () => {
      ran = true;
    });
    await tick(20);
    expect(ran).toBe(false);
    clock.now += 30_001;
    await waiting;
    expect(ran).toBe(true);
    void hung;
  });

  it("gives up waiting with a LockTimeoutError, leaving the holder alone", async () => {
    const { store, clock } = instances(1);
    const holder = new BlobKeyedLock(store, "users", { now: () => clock.now, pollMs: 1 });
    const impatient = new BlobKeyedLock(store, "users", {
      now: () => clock.now,
      pollMs: 1,
      acquireTimeoutMs: 20,
      sleep: async () => {
        clock.now += 10;
      },
    });
    let release!: () => void;
    const held = holder.run("ada", () => new Promise<void>((resolve) => (release = resolve)));
    await tick(5);
    await expect(impatient.run("ada", async () => "never")).rejects.toThrow(LockTimeoutError);
    release();
    await held;
  });

  it("renews its lease while work outlasts it, so another instance cannot take over", async () => {
    const blobs = new FakeBlobs();
    const store = createBlobsVersionedStore(blobs);
    // Real time here: a 30 ms lease renewed every 10 ms, held for 120 ms
    const a = new BlobKeyedLock(store, "users", { ttlMs: 30, pollMs: 2 });
    const b = new BlobKeyedLock(store, "users", { ttlMs: 30, pollMs: 2 });
    const log: string[] = [];
    await Promise.all([
      a.run("ada", async () => {
        log.push("a start");
        await tick(120);
        log.push("a end");
      }),
      (async () => {
        await tick(10);
        await b.run("ada", async () => {
          log.push("b");
        });
      })(),
    ]);
    expect(log).toEqual(["a start", "a end", "b"]);
  });

  it("does not release a lease that another instance has taken over", async () => {
    const { store, clock } = instances(1);
    const slow = new BlobKeyedLock(store, "users", { now: () => clock.now, ttlMs: 1000 });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    let finish!: () => void;
    const first = slow.run("ada", () => new Promise<void>((resolve) => (finish = resolve)));
    await tick(5);
    // The lease runs out and a second instance takes it
    clock.now += 2000;
    const takeover = new BlobKeyedLock(store, "users", { now: () => clock.now, ttlMs: 1000 });
    let finishSecond!: () => void;
    const second = takeover.run(
      "ada",
      () => new Promise<void>((resolve) => (finishSecond = resolve)),
    );
    await tick(5);
    // The first holder finishes: its release must not free the second holder's lease
    finish();
    await first;
    let thirdRan = false;
    const third = new BlobKeyedLock(store, "users", { now: () => clock.now, pollMs: 1 }).run(
      "ada",
      async () => {
        thirdRan = true;
      },
    );
    await tick(20);
    expect(thirdRan).toBe(false);
    finishSecond();
    await second;
    await third;
    expect(thirdRan).toBe(true);
    warn.mockRestore();
  });

  it("does not hide the work's own failure when releasing fails", async () => {
    const blobs = new FakeBlobs();
    const lock = new BlobKeyedLock(createBlobsVersionedStore(blobs), "users", { pollMs: 1 });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    await expect(
      lock.run("ada", async () => {
        blobs.inject("throws_without_writing");
        throw new Error("the work failed");
      }),
    ).rejects.toThrow("the work failed");
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });

  it("is not fooled by a Blobs write that claims a win it did not make", async () => {
    const blobs = new FakeBlobs();
    const lock = new BlobKeyedLock(createBlobsVersionedStore(blobs), "users", { pollMs: 1 });
    blobs.inject("claims_win_without_writing");
    // The first attempt lies and loses, so the lock tries again and holds the lease for real
    await expect(lock.run("ada", async () => blobs.entries.size)).resolves.toBe(1);
  });

  it("names its leases by hash, so a key's own text is never a blob name", async () => {
    const { made, blobs } = instances(1);
    await made[0]?.locks("users").run("ada.lovelace/../secret", async () => {
      expect(
        [...blobs.entries.keys()].every((key) => /^lock-users-[A-Za-z0-9_-]+$/.test(key)),
      ).toBe(true);
    });
  });
});

describe("BlobEphemeralStore across instances", () => {
  it("gives a value put on one instance to another", async () => {
    const { made } = instances(2);
    const [a, b] = made;
    await a?.ephemeral("codes", textCodec).put("k", "v", 1000);
    expect(await b?.ephemeral("codes", textCodec).peek("k")).toBe("v");
    expect(await b?.ephemeral("codes", textCodec).take("k")).toBe("v");
    expect(await a?.ephemeral("codes", textCodec).peek("k")).toBeUndefined();
  });

  it("gives a value to exactly one of several instances racing to take it", async () => {
    const { made } = instances(4);
    await made[0]?.ephemeral("codes", textCodec).put("k", "v", 1000);
    const taken = await Promise.all(
      made.flatMap((instance) => [
        instance.ephemeral("codes", textCodec).take("k"),
        instance.ephemeral("codes", textCodec).take("k"),
      ]),
    );
    expect(taken.filter((value) => value !== undefined)).toEqual(["v"]);
  });

  it("leaves a value taken when a lying write claims the take", async () => {
    const { made, blobs } = instances(1);
    const store = made[0]?.ephemeral("codes", textCodec);
    await store?.put("k", "v", 1000);
    blobs.inject("claims_win_without_writing");
    // The lying take does not count, and the value is still there for a real one
    expect(await store?.take("k")).toBeUndefined();
    expect(await store?.take("k")).toBe("v");
    expect(await store?.take("k")).toBeUndefined();
  });

  it("never uses a secret as a blob name, and keeps namespaces apart", async () => {
    const { made, blobs } = instances(1);
    const codes = made[0]?.ephemeral("codes", textCodec);
    await codes?.put("super-secret-code", "v", 1000);
    expect([...blobs.entries.keys()].some((key) => key.includes("super-secret"))).toBe(false);
    expect(await made[0]?.ephemeral("logins", textCodec).peek("super-secret-code")).toBeUndefined();
  });

  it("reads an entry it cannot decode as absent", async () => {
    const { made, blobs } = instances(1);
    const store = made[0]?.ephemeral("codes", textCodec);
    await store?.put("k", "v", 1000);
    for (const [key, entry] of blobs.entries) blobs.entries.set(key, { ...entry, data: "{" });
    expect(await store?.peek("k")).toBeUndefined();
    expect(await store?.take("k")).toBeUndefined();
  });
});

describe("BlobAttemptLimiter across instances", () => {
  it("counts failures made on different instances together", async () => {
    const { made } = instances(3);
    const options = { max: 3, windowMs: 1000 };
    await made[0]?.limiter("login", options).fail("ada");
    await made[1]?.limiter("login", options).fail("ada");
    expect(await made[2]?.limiter("login", options).blocked("ada")).toBe(false);
    await made[2]?.limiter("login", options).fail("ada");
    expect(await made[0]?.limiter("login", options).blocked("ada")).toBe(true);
    await made[1]?.limiter("login", options).reset("ada");
    expect(await made[2]?.limiter("login", options).blocked("ada")).toBe(false);
  });

  it("counts failures that race, by recording again after losing", async () => {
    const { made } = instances(4);
    const options = { max: 4, windowMs: 1000 };
    await Promise.all(made.map((instance) => instance.limiter("login", options).fail("ada")));
    expect(await made[0]?.limiter("login", options).blocked("ada")).toBe(true);
  });

  it("drops a failure rather than erroring when it keeps losing the race", async () => {
    const { made } = instances(1);
    const limiter = made[0]?.limiter("login", { max: 1, windowMs: 1000 });
    // Every write attempt lies and loses
    const blobs = new FakeBlobs();
    const lying = createBlobCoordination(createBlobsVersionedStore(blobs)).limiter("login", {
      max: 1,
      windowMs: 1000,
    });
    blobs.inject(...Array<"claims_win_without_writing">(5).fill("claims_win_without_writing"));
    await expect(lying.fail("ada")).resolves.toBeUndefined();
    expect(await lying.blocked("ada")).toBe(false);
    void limiter;
  });

  it("keeps a key's text out of blob names", async () => {
    const { made, blobs } = instances(1);
    await made[0]?.limiter("login", { max: 1, windowMs: 1000 }).fail("ada@example.com");
    expect([...blobs.entries.keys()].some((key) => key.includes("ada"))).toBe(false);
  });
});

describe("createBlobCoordination", () => {
  it("gives the same object for a namespace, and refuses another codec for an ephemeral one", () => {
    const { made } = instances(1);
    const coordination = made[0];
    expect(coordination?.locks("a")).toBe(coordination?.locks("a"));
    expect(coordination?.locks("a")).not.toBe(coordination?.locks("b"));
    const one = coordination?.ephemeral("one", textCodec);
    expect(coordination?.ephemeral("one", textCodec)).toBe(one);
    expect(() =>
      coordination?.ephemeral(
        "one",
        jsonCodec((value) => (typeof value === "number" ? value : undefined)),
      ),
    ).toThrow("another codec");
  });
});

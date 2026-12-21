import { describe, expect, it } from "vitest";
import { FakeBlobs } from "../../testing/fakeBlobs.ts";
import { createBlobCoordination } from "../blobs/blobCoordination.ts";
import { createBlobsVersionedStore } from "../blobs/versionedStore.ts";
import { jsonCodec } from "../codec.ts";
import { createMemoryCoordination } from "../coordination.ts";
import { MemoryEphemeralStore, type EphemeralStore } from "../ephemeralStore.ts";

const textCodec = jsonCodec((value) => (typeof value === "string" ? value : undefined));

type Made = { store: EphemeralStore<string>; clock: { now: number } };

/** Every `EphemeralStore` implementation runs this suite; a shared one is added here. */
const IMPLEMENTATIONS = [
  [
    "MemoryEphemeralStore",
    (): Made => {
      const clock = { now: 0 };
      return { store: new MemoryEphemeralStore<string>(() => clock.now), clock };
    },
  ],
  [
    "createMemoryCoordination().ephemeral",
    (): Made => {
      const clock = { now: 0 };
      const store = createMemoryCoordination(() => clock.now).ephemeral("test", textCodec);
      return { store, clock };
    },
  ],
  [
    "createBlobCoordination().ephemeral",
    (): Made => {
      const clock = { now: 0 };
      const store = createBlobCoordination(
        createBlobsVersionedStore(new FakeBlobs({ yields: 2 })),
        { now: () => clock.now },
      ).ephemeral("test", textCodec);
      return { store, clock };
    },
  ],
] as const;

describe.each(IMPLEMENTATIONS)("EphemeralStore contract: %s", (_name, make) => {
  it("keeps a value until it expires", async () => {
    const { store, clock } = make();
    await store.put("k", "v", 100);
    expect(await store.peek("k")).toBe("v");
    clock.now = 99;
    expect(await store.peek("k")).toBe("v");
    clock.now = 100;
    expect(await store.peek("k")).toBeUndefined();
  });

  it("leaves a peeked value in place", async () => {
    const { store } = make();
    await store.put("k", "v", 1000);
    expect(await store.peek("k")).toBe("v");
    expect(await store.peek("k")).toBe("v");
    expect(await store.take("k")).toBe("v");
  });

  it("gives a taken value out only once", async () => {
    const { store } = make();
    await store.put("k", "v", 1000);
    expect(await store.take("k")).toBe("v");
    expect(await store.take("k")).toBeUndefined();
    expect(await store.peek("k")).toBeUndefined();
  });

  it("gives a value to exactly one of several concurrent takers", async () => {
    const { store } = make();
    await store.put("k", "v", 1000);
    const taken = await Promise.all([store.take("k"), store.take("k"), store.take("k")]);
    expect(taken.filter((value) => value !== undefined)).toEqual(["v"]);
  });

  it("does not give out an expired value to take", async () => {
    const { store, clock } = make();
    await store.put("k", "v", 10);
    clock.now = 10;
    expect(await store.take("k")).toBeUndefined();
  });

  it("replaces a value and its expiry when a key is put again", async () => {
    const { store, clock } = make();
    await store.put("k", "old", 10);
    clock.now = 5;
    await store.put("k", "new", 10);
    clock.now = 12;
    expect(await store.peek("k")).toBe("new");
    clock.now = 15;
    expect(await store.peek("k")).toBeUndefined();
  });

  it("keeps keys apart", async () => {
    const { store } = make();
    await store.put("a", "1", 1000);
    await store.put("b", "2", 1000);
    expect(await store.take("a")).toBe("1");
    expect(await store.peek("b")).toBe("2");
  });
});

describe("createMemoryCoordination().ephemeral", () => {
  it("gives the same store for a namespace, and keeps namespaces apart", async () => {
    const coordination = createMemoryCoordination();
    const one = coordination.ephemeral("one", textCodec);
    expect(coordination.ephemeral("one", textCodec)).toBe(one);
    await one.put("k", "v", 1000);
    expect(await coordination.ephemeral("two", textCodec).peek("k")).toBeUndefined();
  });

  it("refuses a namespace that is asked for with another codec", () => {
    const coordination = createMemoryCoordination();
    coordination.ephemeral("one", textCodec);
    expect(() =>
      coordination.ephemeral(
        "one",
        jsonCodec((value) => (typeof value === "number" ? value : undefined)),
      ),
    ).toThrow("another codec");
  });
});

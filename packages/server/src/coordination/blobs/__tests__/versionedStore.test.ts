import { describe, expect, it } from "vitest";
import { FakeBlobs } from "../../../testing/fakeBlobs.ts";
import { createBlobsVersionedStore } from "../versionedStore.ts";

function setup(options: ConstructorParameters<typeof FakeBlobs>[0] = {}) {
  const blobs = new FakeBlobs(options);
  return { blobs, store: createBlobsVersionedStore(blobs) };
}

describe("createBlobsVersionedStore", () => {
  it("reads back what was saved, with a version that changes on every write", async () => {
    const { store } = setup();
    expect(await store.load("k")).toBeUndefined();
    const first = await store.saveIfAbsent("k", "one");
    expect(first).toBeDefined();
    expect(await store.load("k")).toEqual({ value: "one", version: first });
    const second = await store.saveIfVersion("k", "two", first ?? "");
    expect(second).toBeDefined();
    expect(second).not.toBe(first);
    expect(await store.load("k")).toEqual({ value: "two", version: second });
  });

  it("keeps values with any characters, including ones that look like an entry", async () => {
    const { store } = setup();
    const odd = '{"n":"x","v":"y"}\n\u0000é';
    await store.saveIfAbsent("k", odd);
    expect((await store.load("k"))?.value).toBe(odd);
  });

  it("lets exactly one of several writers create a key", async () => {
    const { store } = setup({ yields: 3 });
    const wins = await Promise.all(
      Array.from({ length: 6 }, (_, i) => store.saveIfAbsent("k", `writer ${i}`)),
    );
    const won = wins.flatMap((version, i) => (version === undefined ? [] : [i]));
    expect(won).toHaveLength(1);
    expect((await store.load("k"))?.value).toBe(`writer ${won[0]}`);
  });

  it("lets exactly one of several writers replace a version", async () => {
    const { store } = setup({ yields: 3 });
    const first = await store.saveIfAbsent("k", "start");
    const wins = await Promise.all(
      Array.from({ length: 6 }, (_, i) => store.saveIfVersion("k", `writer ${i}`, first ?? "")),
    );
    expect(wins.filter((version) => version !== undefined)).toHaveLength(1);
  });

  it("loses a write over a version that has moved on", async () => {
    const { store } = setup();
    const first = await store.saveIfAbsent("k", "one");
    await store.saveIfVersion("k", "two", first ?? "");
    expect(await store.saveIfVersion("k", "three", first ?? "")).toBeUndefined();
    expect((await store.load("k"))?.value).toBe("two");
  });

  it("saves over whatever is there when the write is not conditional", async () => {
    const { store } = setup();
    await store.save("k", "one");
    await store.save("k", "two");
    expect((await store.load("k"))?.value).toBe("two");
  });

  it("never writes a conditional write without a condition, and never uses setJSON", async () => {
    const { store, blobs } = setup();
    const first = await store.saveIfAbsent("a", "1");
    await store.saveIfVersion("a", "2", first ?? "");
    expect(blobs.sets.map((set) => set.conditional)).toEqual([true, true]);
    expect("setJSON" in blobs).toBe(false);
  });

  describe("when Netlify Blobs misbehaves", () => {
    it("does not believe a write that claims to have won without writing (#741)", async () => {
      const { store, blobs } = setup();
      blobs.inject("claims_win_without_writing");
      expect(await store.saveIfAbsent("k", "mine")).toBeUndefined();
      expect(await store.load("k")).toBeUndefined();
    });

    it("does not believe a lying win over a version either", async () => {
      const { store, blobs } = setup();
      const first = await store.saveIfAbsent("k", "one");
      blobs.inject("claims_win_without_writing");
      expect(await store.saveIfVersion("k", "two", first ?? "")).toBeUndefined();
      expect((await store.load("k"))?.value).toBe("one");
    });

    it("does not take another writer's value as its own win when it lies", async () => {
      const { store, blobs } = setup();
      await store.saveIfAbsent("k", "theirs");
      blobs.inject("claims_win_without_writing");
      expect(await store.saveIfAbsent("k", "mine")).toBeUndefined();
      expect((await store.load("k"))?.value).toBe("theirs");
    });

    it("counts a write that landed but threw as a win, with the version that is stored", async () => {
      const { store, blobs } = setup();
      blobs.inject("writes_then_throws");
      const version = await store.saveIfAbsent("k", "mine");
      expect(version).toBeDefined();
      expect(await store.load("k")).toEqual({ value: "mine", version });
    });

    it("rethrows a failure when the write did not land", async () => {
      const { store, blobs } = setup();
      blobs.inject("throws_without_writing");
      await expect(store.saveIfAbsent("k", "mine")).rejects.toThrow("503");
      expect(await store.saveIfAbsent("k", "mine")).toBeDefined();
    });

    it("rethrows a failure even when another writer holds the key", async () => {
      const { store, blobs } = setup();
      await store.saveIfAbsent("k", "theirs");
      blobs.inject("throws_without_writing");
      await expect(store.saveIfAbsent("k", "mine")).rejects.toThrow("503");
    });

    it("refuses a read with no ETag, which would make a later write unconditional", async () => {
      const { store } = setup({ emptyEtags: true });
      await store.saveIfAbsent("k", "x").catch(() => undefined);
      await expect(store.load("k")).rejects.toThrow("no ETag");
    });

    it("refuses to write over an empty version", async () => {
      const { store } = setup();
      await store.saveIfAbsent("k", "x");
      expect(() => store.saveIfVersion("k", "y", "")).toThrow("version it read");
    });

    it("reads an entry it did not write as empty, which a takeover can replace", async () => {
      const { store, blobs } = setup();
      blobs.entries.set("k", { data: "not json", etag: "e1" });
      const found = await store.load("k");
      expect(found).toEqual({ value: "", version: "e1" });
      expect(await store.saveIfVersion("k", "mine", "e1")).toBeDefined();
    });
  });
});

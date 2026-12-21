import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { FakeBlobs } from "../../testing/fakeBlobs.ts";
import { LocalFileStore } from "../localFile.ts";
import { LocalMemoryStore } from "../localMemory.ts";
import { NetlifyBlobStore } from "../netlifyBlobs.ts";
import type { DocumentStore } from "../types.ts";

const bytes = (text: string) => new TextEncoder().encode(text);
const text = (data: Uint8Array | null | undefined) => new TextDecoder().decode(data ?? undefined);
const folders: string[] = [];

async function fileStore(): Promise<DocumentStore> {
  const folder = await mkdtemp(join(tmpdir(), "chefe-store-"));
  folders.push(folder);
  return new LocalFileStore(folder, ".bin");
}

afterEach(async () => {
  await Promise.all(folders.splice(0).map((f) => rm(f, { recursive: true, force: true })));
});

/** Every `DocumentStore` implementation runs this suite. */
describe.each([
  { engine: "local-memory", open: async (): Promise<DocumentStore> => new LocalMemoryStore() },
  { engine: "local-file", open: fileStore },
  {
    engine: "netlify-blobs",
    open: async (): Promise<DocumentStore> =>
      new NetlifyBlobStore("site", "chefe-test", "", new FakeBlobs({ yields: 3 })),
  },
])("compare-and-swap on $engine", ({ open }) => {
  it("loads bytes with a version, and nothing for a missing key", async () => {
    const store = await open();
    expect(await store.loadVersioned("k")).toBeNull();
    await store.save("k", bytes("one"));
    const loaded = await store.loadVersioned("k");
    expect(text(loaded?.data)).toBe("one");
    expect(loaded?.version).toBeTruthy();
  });

  it("saves over the version it read and gives out a new one", async () => {
    const store = await open();
    await store.save("k", bytes("one"));
    const first = await store.loadVersioned("k");
    expect(await store.saveIfVersion("k", bytes("two"), first?.version ?? "")).toBe(true);
    const second = await store.loadVersioned("k");
    expect(text(second?.data)).toBe("two");
    expect(second?.version).not.toBe(first?.version);
  });

  it("refuses a version that has moved on, leaving what is there", async () => {
    const store = await open();
    await store.save("k", bytes("one"));
    const first = await store.loadVersioned("k");
    await store.saveIfVersion("k", bytes("two"), first?.version ?? "");
    expect(await store.saveIfVersion("k", bytes("three"), first?.version ?? "")).toBe(false);
    expect(text(await store.load("k"))).toBe("two");
  });

  it("refuses a write over a key that is gone", async () => {
    const store = await open();
    await store.save("k", bytes("one"));
    const first = await store.loadVersioned("k");
    await store.delete("k");
    expect(await store.saveIfVersion("k", bytes("two"), first?.version ?? "")).toBe(false);
    expect(await store.load("k")).toBeNull();
  });

  it("lets exactly one of several writers win a version", async () => {
    const store = await open();
    await store.save("k", bytes("start"));
    const first = await store.loadVersioned("k");
    const writers = ["a", "b", "c", "d"];
    const results = await Promise.all(
      writers.map((w) => store.saveIfVersion("k", bytes(w), first?.version ?? "")),
    );
    expect(results.filter((won) => won)).toHaveLength(1);
    expect(text(await store.load("k"))).toBe(writers[results.indexOf(true)]);
  });

  it("keeps binary bytes exactly", async () => {
    const store = await open();
    const binary = Uint8Array.from([0, 255, 128, 10, 13, 200]);
    await store.save("k", bytes("x"));
    const first = await store.loadVersioned("k");
    await store.saveIfVersion("k", binary, first?.version ?? "");
    expect([...((await store.load("k")) ?? [])]).toEqual([...binary]);
  });

  it("refuses an unsafe key", async () => {
    const store = await open();
    await expect(store.loadVersioned("../x")).rejects.toThrow("Unsafe storage key");
    await expect(store.saveIfVersion("../x", bytes("x"), "1")).rejects.toThrow("Unsafe");
  });
});

describe("netlify-blobs does not believe a write's answer", () => {
  function setup(options: ConstructorParameters<typeof FakeBlobs>[0] = {}) {
    const blobs = new FakeBlobs(options);
    return { blobs, store: new NetlifyBlobStore("site", "chefe-test", "", blobs) };
  }

  it("treats a write that claims a win without writing as lost (#741)", async () => {
    const { store, blobs } = setup();
    await store.save("k", bytes("one"));
    const first = await store.loadVersioned("k");
    blobs.inject("claims_win_without_writing");
    expect(await store.saveIfVersion("k", bytes("two"), first?.version ?? "")).toBe(false);
    expect(text(await store.load("k"))).toBe("one");
  });

  it("treats a claimed create that did not write as lost", async () => {
    const { store, blobs } = setup();
    blobs.inject("claims_win_without_writing");
    expect(await store.saveIfAbsent("k", bytes("mine"))).toBe(false);
    expect(await store.load("k")).toBeNull();
  });

  it("does not take another writer's identical bytes for its own win", async () => {
    const { store, blobs } = setup();
    await store.save("k", bytes("same"));
    const first = await store.loadVersioned("k");
    // Someone else writes the same bytes, then our write lies about winning
    await store.saveIfVersion("k", bytes("same"), first?.version ?? "");
    blobs.inject("claims_win_without_writing");
    expect(await store.saveIfVersion("k", bytes("same"), first?.version ?? "")).toBe(false);
  });

  it("counts a write that landed but threw as a win", async () => {
    const { store, blobs } = setup();
    await store.save("k", bytes("one"));
    const first = await store.loadVersioned("k");
    blobs.inject("writes_then_throws");
    expect(await store.saveIfVersion("k", bytes("two"), first?.version ?? "")).toBe(true);
    expect(text(await store.load("k"))).toBe("two");
  });

  it("rethrows a failure when the write did not land", async () => {
    const { store, blobs } = setup();
    blobs.inject("throws_without_writing");
    await expect(store.saveIfAbsent("k", bytes("mine"))).rejects.toThrow("503");
  });

  it("refuses a read with no ETag, which would make a later write unconditional", async () => {
    const { store } = setup({ emptyEtags: true });
    await store.save("k", bytes("one"));
    await expect(store.loadVersioned("k")).rejects.toThrow("no ETag");
  });

  it("refuses to write over an empty version", async () => {
    const { store } = setup();
    await store.save("k", bytes("one"));
    await expect(store.saveIfVersion("k", bytes("two"), "")).rejects.toThrow("version it read");
  });

  it("asks Netlify for conditional writes only, and prefixes keys", async () => {
    const { store, blobs } = setup();
    await store.saveIfAbsent("k", bytes("one"));
    const first = await store.loadVersioned("k");
    await store.saveIfVersion("k", bytes("two"), first?.version ?? "");
    expect(blobs.sets).toEqual([
      { key: "k", conditional: true },
      { key: "k", conditional: true },
    ]);
  });
});

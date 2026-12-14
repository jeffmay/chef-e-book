import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { LocalFileStore } from "../localFile.ts";
import { LocalMemoryStore } from "../localMemory.ts";
import { NetlifyBlobStore } from "../netlifyBlobs.ts";
import type { DocumentStore } from "../types.ts";

const set = vi.fn();
vi.mock("@netlify/blobs", () => ({ getStore: () => ({ set }) }));

const bytes = (text: string) => new TextEncoder().encode(text);
const folders: string[] = [];

async function fileStore(): Promise<DocumentStore> {
  const folder = await mkdtemp(join(tmpdir(), "chefe-store-"));
  folders.push(folder);
  return new LocalFileStore(folder, ".bin");
}

afterEach(async () => {
  await Promise.all(folders.splice(0).map((f) => rm(f, { recursive: true, force: true })));
  set.mockReset();
});

describe.each([
  { engine: "local-memory", open: async (): Promise<DocumentStore> => new LocalMemoryStore() },
  { engine: "local-file", open: fileStore },
])("saveIfAbsent on $engine", ({ open }) => {
  it("saves when the key is free, and leaves a taken key alone", async () => {
    const store = await open();

    await expect(store.saveIfAbsent("key", bytes("first"))).resolves.toBe(true);
    await expect(store.saveIfAbsent("key", bytes("second"))).resolves.toBe(false);

    expect(new TextDecoder().decode((await store.load("key")) ?? undefined)).toBe("first");
  });

  it("lets exactly one of several racing writers win, and keeps what it wrote", async () => {
    const store = await open();
    const writers = ["a", "b", "c", "d"];

    const results = await Promise.all(writers.map((w) => store.saveIfAbsent("key", bytes(w))));

    expect(results.filter((saved) => saved)).toHaveLength(1);
    const winner = writers[results.indexOf(true)];
    expect(new TextDecoder().decode((await store.load("key")) ?? undefined)).toBe(winner);
  });

  it("refuses an unsafe key", async () => {
    const store = await open();

    await expect(store.saveIfAbsent("../x", bytes("x"))).rejects.toThrow("Unsafe storage key");
  });
});

describe("saveIfAbsent on netlify-blobs", () => {
  it("asks Netlify to write only a new key, and says whether it did", async () => {
    const store = new NetlifyBlobStore("site", "chefe-server_keys", "");
    set.mockResolvedValueOnce({ modified: true }).mockResolvedValueOnce({ modified: false });

    await expect(store.saveIfAbsent("key", bytes("first"))).resolves.toBe(true);
    await expect(store.saveIfAbsent("key", bytes("second"))).resolves.toBe(false);

    expect(set).toHaveBeenCalledWith("key", expect.any(Blob), { onlyIfNew: true });
  });
});

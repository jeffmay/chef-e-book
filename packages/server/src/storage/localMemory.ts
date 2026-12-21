import { assertSafeKey, type DocumentStore, type VersionedBytes } from "./types.ts";

export class LocalMemoryStore implements DocumentStore {
  private readonly docs = new Map<string, { data: Uint8Array; version: string }>();
  private versions = 0;

  private put(key: string, data: Uint8Array): void {
    // A fresh version for every write, even of the same bytes
    this.docs.set(key, { data, version: String(++this.versions) });
  }

  async load(bookId: string): Promise<Uint8Array | null> {
    assertSafeKey(bookId);
    return this.docs.get(bookId)?.data ?? null;
  }

  async loadVersioned(key: string): Promise<VersionedBytes | null> {
    assertSafeKey(key);
    return this.docs.get(key) ?? null;
  }

  async save(bookId: string, data: Uint8Array): Promise<void> {
    assertSafeKey(bookId);
    this.put(bookId, data);
  }

  async saveIfAbsent(key: string, data: Uint8Array): Promise<boolean> {
    assertSafeKey(key);
    if (this.docs.has(key)) return false;
    this.put(key, data);
    return true;
  }

  // No `await` between checking the version and writing, so two writers cannot both win
  async saveIfVersion(key: string, data: Uint8Array, version: string): Promise<boolean> {
    assertSafeKey(key);
    if (this.docs.get(key)?.version !== version) return false;
    this.put(key, data);
    return true;
  }

  async delete(bookId: string): Promise<void> {
    assertSafeKey(bookId);
    this.docs.delete(bookId);
  }
}

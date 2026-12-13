import { assertSafeKey, type DocumentStore } from "./types.ts";

export class LocalMemoryStore implements DocumentStore {
  private readonly docs = new Map<string, Uint8Array>();

  async load(bookId: string): Promise<Uint8Array | null> {
    assertSafeKey(bookId);
    return this.docs.get(bookId) ?? null;
  }

  async save(bookId: string, data: Uint8Array): Promise<void> {
    assertSafeKey(bookId);
    this.docs.set(bookId, data);
  }

  async delete(bookId: string): Promise<void> {
    assertSafeKey(bookId);
    this.docs.delete(bookId);
  }
}

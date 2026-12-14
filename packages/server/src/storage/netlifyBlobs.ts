import { getStore } from "@netlify/blobs";
import { assertSafeKey, type DocumentStore } from "./types.ts";

export class NetlifyBlobStore implements DocumentStore {
  private readonly siteId: string;
  private readonly storeName: string;
  private readonly keyPrefix: string;

  constructor(siteId: string, storeName = "recipe-books", keyPrefix = "book-") {
    this.siteId = siteId;
    this.storeName = storeName;
    this.keyPrefix = keyPrefix;
  }

  private store() {
    return getStore({
      siteID: this.siteId,
      name: this.storeName,
    });
  }

  private keyFor(key: string): string {
    assertSafeKey(key);
    return `${this.keyPrefix}${key}`;
  }

  async load(bookId: string): Promise<Uint8Array | null> {
    const blob = await this.store().get(this.keyFor(bookId), {
      type: "arrayBuffer",
    });
    if (blob == null) return null;
    return new Uint8Array(blob);
  }

  async save(bookId: string, data: Uint8Array): Promise<void> {
    await this.store().set(this.keyFor(bookId), toBlob(data));
  }

  async saveIfAbsent(key: string, data: Uint8Array): Promise<boolean> {
    const result = await this.store().set(this.keyFor(key), toBlob(data), { onlyIfNew: true });
    return result.modified;
  }

  async delete(bookId: string): Promise<void> {
    await this.store().delete(this.keyFor(bookId));
  }
}

function toBlob(data: Uint8Array): Blob {
  const safelySlicedBuffer = new Uint8Array(data).buffer.slice(
    data.byteOffset,
    data.byteOffset + data.byteLength,
  );
  return new Blob([safelySlicedBuffer]);
}

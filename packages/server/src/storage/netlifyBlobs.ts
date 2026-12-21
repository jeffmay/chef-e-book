import { getStore } from "@netlify/blobs";
import { assertSafeKey, type DocumentStore, type VersionedBytes } from "./types.ts";

type SetOptions = { onlyIfNew: true } | { onlyIfMatch: string };

/**
 * The part of a Netlify Blobs `Store` this adapter uses, so tests can swap in `FakeBlobs`, which
 * races writers and fails on demand. Method syntax keeps the real `Store` assignable.
 */
export type RawBlobs = {
  getWithMetadata(
    key: string,
    options: { type: "arrayBuffer"; consistency: "strong" },
  ): Promise<{ data: ArrayBuffer; etag?: string } | null>;
  set(key: string, data: Blob, options?: SetOptions): Promise<{ modified: boolean; etag?: string }>;
  delete(key: string): Promise<void>;
};

export class NetlifyBlobStore implements DocumentStore {
  private readonly siteId: string;
  private readonly storeName: string;
  private readonly keyPrefix: string;
  private readonly blobs: RawBlobs | undefined;
  private readonly token: string | undefined;

  /**
   * `blobs` replaces the real store (tests). `token` is for code running outside the site's own
   * runtime (see `blobsTokenFrom`); inside it the platform supplies access.
   */
  constructor(
    siteId: string,
    storeName = "recipe-books",
    keyPrefix = "book-",
    blobs?: RawBlobs,
    token?: string,
  ) {
    this.siteId = siteId;
    this.storeName = storeName;
    this.keyPrefix = keyPrefix;
    this.blobs = blobs;
    this.token = token;
  }

  private store(): RawBlobs {
    return (
      this.blobs ??
      getStore({
        siteID: this.siteId,
        name: this.storeName,
        ...(this.token !== undefined ? { token: this.token } : {}),
      })
    );
  }

  private keyFor(key: string): string {
    assertSafeKey(key);
    return `${this.keyPrefix}${key}`;
  }

  async load(bookId: string): Promise<Uint8Array | null> {
    return (await this.loadVersioned(bookId))?.data ?? null;
  }

  /**
   * Reads with strong consistency, so a version is the latest one. Refuses a read with no ETag:
   * an empty `onlyIfMatch` makes a write unconditional.
   */
  async loadVersioned(key: string): Promise<VersionedBytes | null> {
    const name = this.keyFor(key);
    const blob = await this.store().getWithMetadata(name, {
      type: "arrayBuffer",
      consistency: "strong",
    });
    if (blob === null) return null;
    if (blob.etag === undefined || blob.etag === "") {
      throw new Error(`Netlify Blobs gave no ETag for "${name}", so it cannot be written safely.`);
    }
    return { data: new Uint8Array(blob.data), version: blob.etag };
  }

  async save(bookId: string, data: Uint8Array): Promise<void> {
    await this.store().set(this.keyFor(bookId), toBlob(data));
  }

  async saveIfAbsent(key: string, data: Uint8Array): Promise<boolean> {
    return this.conditionalWrite(key, data, { onlyIfNew: true });
  }

  async saveIfVersion(key: string, data: Uint8Array, version: string): Promise<boolean> {
    if (version === "") throw new Error("A conditional write needs the version it read.");
    return this.conditionalWrite(key, data, { onlyIfMatch: version });
  }

  /**
   * A conditional write, not trusting its answer: Blobs promise no concurrency control, and a write
   * that failed with a status other than 412 has been seen to report `modified: true`
   * (netlify/primitives#741). After a write that claims to have won it reads the key back: the
   * bytes must be ours and the ETag must be the one the write returned (or, when it returned none,
   * must have changed). A write that threw may still have landed and is settled the same way; its
   * error is rethrown only when the key plainly does not hold our bytes.
   */
  private async conditionalWrite(
    key: string,
    data: Uint8Array,
    condition: SetOptions,
  ): Promise<boolean> {
    const name = this.keyFor(key);
    let claimed: { modified: boolean; etag?: string } | undefined;
    let failure: unknown;
    try {
      claimed = await this.store().set(name, toBlob(data), condition);
    } catch (error) {
      failure = error;
    }
    if (claimed?.modified === false) return false;
    const now = await this.loadVersioned(key);
    const ours =
      now !== null &&
      sameBytes(now.data, data) &&
      (claimed?.etag !== undefined && claimed.etag !== ""
        ? now.version === claimed.etag
        : "onlyIfMatch" in condition
          ? now.version !== condition.onlyIfMatch
          : true);
    if (ours) return true;
    if (failure !== undefined) throw failure;
    return false;
  }

  async delete(bookId: string): Promise<void> {
    await this.store().delete(this.keyFor(bookId));
  }
}

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  return a.length === b.length && a.every((byte, i) => byte === b[i]);
}

function toBlob(data: Uint8Array): Blob {
  const safelySlicedBuffer = new Uint8Array(data).buffer.slice(
    data.byteOffset,
    data.byteOffset + data.byteLength,
  );
  return new Blob([safelySlicedBuffer]);
}

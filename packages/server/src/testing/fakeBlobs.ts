import type { RawBlobs } from "../storage/netlifyBlobs.ts";
import type { BlobsStore } from "../coordination/blobs/versionedStore.ts";

/** How the next conditional write misbehaves. */
export type BlobFault =
  /** Answers `modified: true` and an ETag without writing: the 503 reported in netlify/primitives#741. */
  | "claims_win_without_writing"
  /** Writes, then fails, so the caller cannot tell whether it landed. */
  | "writes_then_throws"
  /** Fails without writing. */
  | "throws_without_writing";

export type FakeBlobsOptions = {
  /** How many times each call gives up the thread before it acts, so concurrent callers interleave. */
  yields?: number;
  /** Reads answer an empty ETag, which would turn `onlyIfMatch` into an unconditional write. */
  emptyEtags?: boolean;
};

type SetOptions = { onlyIfNew: true } | { onlyIfMatch: string };

/**
 * Netlify Blobs in memory: ETags, `onlyIfNew` and `onlyIfMatch` that decide atomically (as the real
 * service does), calls that yield so writers race, and faults to inject. It is not a `Store`: only
 * the parts `BlobsStore` (text) and `RawBlobs` (bytes) name, so a test that reaches for `setJSON`
 * does not compile.
 */
export class FakeBlobs implements BlobsStore, RawBlobs {
  readonly entries = new Map<string, { data: Uint8Array; etag: string }>();
  /** Every `set` as made, for tests that check what was asked of the service. */
  readonly sets: { key: string; conditional: boolean }[] = [];
  readonly #faults: BlobFault[] = [];
  readonly #options: FakeBlobsOptions;
  #etags = 0;

  constructor(options: FakeBlobsOptions = {}) {
    this.#options = options;
  }

  /** Queues faults, each used by one conditional write, in order. */
  inject(...faults: BlobFault[]): void {
    this.#faults.push(...faults);
  }

  /** What `key` holds, as text. */
  text(key: string): string | undefined {
    const found = this.entries.get(key);
    return found === undefined ? undefined : new TextDecoder().decode(found.data);
  }

  /** Puts text in directly, as if another writer had (with a fresh ETag unless given). */
  put(key: string, text: string, etag = `etag-${++this.#etags}`): void {
    this.entries.set(key, { data: new TextEncoder().encode(text), etag });
  }

  async #yield(): Promise<void> {
    for (let i = 0; i < (this.#options.yields ?? 1); i++) await Promise.resolve();
  }

  getWithMetadata(
    key: string,
    options: { type: "text"; consistency: "strong" },
  ): Promise<{ data: string; etag?: string } | null>;
  getWithMetadata(
    key: string,
    options: { type: "arrayBuffer"; consistency: "strong" },
  ): Promise<{ data: ArrayBuffer; etag?: string } | null>;
  async getWithMetadata(
    key: string,
    options: { type: "text" | "arrayBuffer"; consistency: "strong" },
  ): Promise<{ data: string | ArrayBuffer; etag?: string } | null> {
    await this.#yield();
    const found = this.entries.get(key);
    if (found === undefined) return null;
    const etag = this.#options.emptyEtags === true ? "" : found.etag;
    if (options.type === "text") return { data: new TextDecoder().decode(found.data), etag };
    return { data: new Uint8Array(found.data).buffer, etag };
  }

  async set(
    key: string,
    data: string | Blob,
    options?: SetOptions,
  ): Promise<{ modified: boolean; etag?: string }> {
    const bytes =
      typeof data === "string"
        ? new TextEncoder().encode(data)
        : new Uint8Array(await data.arrayBuffer());
    await this.#yield();
    this.sets.push({ key, conditional: options !== undefined });
    const fault = options === undefined ? undefined : this.#faults.shift();
    if (fault === "claims_win_without_writing") return { modified: true, etag: "claimed" };
    if (fault === "throws_without_writing") throw new Error("503 Service Unavailable");
    const found = this.entries.get(key);
    if (options !== undefined) {
      const allowed =
        "onlyIfNew" in options ? found === undefined : found?.etag === options.onlyIfMatch;
      if (!allowed) return { modified: false };
    }
    const etag = `etag-${++this.#etags}`;
    this.entries.set(key, { data: bytes, etag });
    if (fault === "writes_then_throws") throw new Error("503 Service Unavailable");
    return { modified: true, etag };
  }

  async delete(key: string): Promise<void> {
    await this.#yield();
    this.entries.delete(key);
  }
}

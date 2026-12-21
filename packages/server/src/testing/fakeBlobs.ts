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

/**
 * Netlify Blobs in memory: ETags, `onlyIfNew` and `onlyIfMatch` that decide atomically (as the real
 * service does), calls that yield so writers race, and faults to inject. Not a `Store`: only the
 * part `BlobsStore` names, so a test that reaches for `setJSON` does not compile.
 */
export class FakeBlobs implements BlobsStore {
  readonly entries = new Map<string, { data: string; etag: string }>();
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

  async #yield(): Promise<void> {
    for (let i = 0; i < (this.#options.yields ?? 1); i++) await Promise.resolve();
  }

  async getWithMetadata(key: string): Promise<{ data: string; etag?: string } | null> {
    await this.#yield();
    const found = this.entries.get(key);
    if (found === undefined) return null;
    return { data: found.data, etag: this.#options.emptyEtags === true ? "" : found.etag };
  }

  async set(
    key: string,
    data: string,
    options?: { onlyIfNew: true } | { onlyIfMatch: string },
  ): Promise<{ modified: boolean; etag?: string }> {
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
    this.entries.set(key, { data, etag });
    if (fault === "writes_then_throws") throw new Error("503 Service Unavailable");
    return { modified: true, etag };
  }
}

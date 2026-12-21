/**
 * A key-value store whose writes can be made conditional, which is all the shared coordination
 * state (leases, single-use values, attempt counts) needs. Versions are opaque strings (a blob's
 * ETag); a write names the version it read, and loses if another writer got in between.
 */
export type VersionedStore = {
  /** The current value and its version, or `undefined` when the key holds nothing. */
  load(key: string): Promise<Versioned | undefined>;
  /** Writes only a new key. The new version when this writer won, `undefined` when it lost. */
  saveIfAbsent(key: string, value: string): Promise<string | undefined>;
  /** Writes only over `version`. The new version when this writer won, `undefined` when it lost. */
  saveIfVersion(key: string, value: string, version: string): Promise<string | undefined>;
  /** Writes whatever is there (last writer wins). */
  save(key: string, value: string): Promise<void>;
};

export type Versioned = { value: string; version: string };

/**
 * The part of a Netlify Blobs `Store` the coordination uses. Declared here (with method syntax,
 * so the real `Store` is assignable) so tests can swap in `FakeBlobs`, which races writers and
 * fails on demand.
 */
export type BlobsStore = {
  getWithMetadata(
    key: string,
    options: { type: "text"; consistency: "strong" },
  ): Promise<{ data: string; etag?: string } | null>;
  set(
    key: string,
    data: string,
    options?: { onlyIfNew: true } | { onlyIfMatch: string },
  ): Promise<{ modified: boolean; etag?: string }>;
};

export type VersionedStoreOptions = {
  /** A fresh token for each write, so a writer can tell its own write from another's. */
  nonce?: () => string;
};

/**
 * `VersionedStore` over Netlify Blobs, which do not promise concurrency control (a conditional
 * write that fails with a status other than 412 has been seen to report `modified: true`,
 * netlify/primitives#741). So this adapter never believes a write's answer:
 *
 * - it writes with `set`, never `setJSON` (which has been reported to drop its conditions);
 * - it reads with strong consistency, and refuses a read or a version with no ETag (an empty
 *   `onlyIfMatch` makes the write unconditional);
 * - every value is stored with a fresh nonce, and after a write that claims to have won it reads
 *   the key back: the write won only if the nonce is its own, whatever `modified` said;
 * - a write that throws may still have landed, so it too is settled by reading back, and the
 *   error is rethrown only when the write plainly did not land.
 */
export function createBlobsVersionedStore(
  blobs: BlobsStore,
  options: VersionedStoreOptions = {},
): VersionedStore {
  const nonce = options.nonce ?? (() => crypto.randomUUID());

  async function read(key: string): Promise<(Versioned & { nonce: string }) | undefined> {
    const found = await blobs.getWithMetadata(key, { type: "text", consistency: "strong" });
    if (found === null) return undefined;
    if (found.etag === undefined || found.etag === "") {
      throw new Error(`Netlify Blobs gave no ETag for "${key}", so it cannot be written safely.`);
    }
    const entry = parseEntry(found.data);
    return { value: entry.value, nonce: entry.nonce, version: found.etag };
  }

  async function write(
    key: string,
    value: string,
    condition: { onlyIfNew: true } | { onlyIfMatch: string },
  ): Promise<string | undefined> {
    const mine = nonce();
    let claimed: { modified: boolean } | undefined;
    let failure: unknown;
    try {
      claimed = await blobs.set(key, formatEntry(mine, value), condition);
    } catch (error) {
      failure = error;
    }
    // A write that says it did not happen did not (412); anything else is checked
    if (claimed?.modified === false) return undefined;
    const now = await read(key);
    if (now?.nonce === mine) return now.version;
    if (failure !== undefined) throw failure;
    return undefined;
  }

  return {
    async load(key) {
      const found = await read(key);
      return found === undefined ? undefined : { value: found.value, version: found.version };
    },
    saveIfAbsent: (key, value) => write(key, value, { onlyIfNew: true }),
    saveIfVersion(key, value, version) {
      if (version === "") throw new Error("A conditional write needs the version it read.");
      return write(key, value, { onlyIfMatch: version });
    },
    async save(key, value) {
      await blobs.set(key, formatEntry(nonce(), value));
    },
  };
}

function formatEntry(nonce: string, value: string): string {
  return JSON.stringify({ n: nonce, v: value });
}

/** An entry that is not ours (corrupt, or from another version) reads as an empty value. */
function parseEntry(raw: string): { nonce: string; value: string } {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (
      typeof parsed === "object" &&
      parsed !== null &&
      "n" in parsed &&
      "v" in parsed &&
      typeof parsed.n === "string" &&
      typeof parsed.v === "string"
    ) {
      return { nonce: parsed.n, value: parsed.v };
    }
  } catch {
    // Falls through to the empty entry
  }
  return { nonce: "", value: "" };
}

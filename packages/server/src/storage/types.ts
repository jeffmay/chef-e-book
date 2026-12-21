/** Bytes and the version they were saved as (opaque; equal versions mean unchanged). */
export type VersionedBytes = { data: Uint8Array; version: string };

export interface DocumentStore {
  /** Load raw bytes by key. Returns null if not found. */
  load(key: string): Promise<Uint8Array | null>;
  /** Save raw bytes by key. */
  save(key: string, data: Uint8Array): Promise<void>;
  /**
   * Save raw bytes only when the key holds nothing yet. Resolves `true` when it saved, `false`
   * when the key was taken: of several writers racing to create one entry, exactly one wins.
   */
  saveIfAbsent(key: string, data: Uint8Array): Promise<boolean>;
  /**
   * Load raw bytes with the version they were saved as, for a change that must not overwrite
   * another writer's (see `saveIfVersion`). Returns null if not found.
   */
  loadVersioned(key: string): Promise<VersionedBytes | null>;
  /**
   * Save raw bytes only while the key still holds `version` (as `loadVersioned` gave it):
   * compare-and-swap. Resolves `true` when it saved and `false` when another writer got in first
   * or the key is gone, so the caller reads again and retries. Of several writers racing over one
   * version, exactly one wins.
   */
  saveIfVersion(key: string, data: Uint8Array, version: string): Promise<boolean>;
  /** Delete an entry. */
  delete(key: string): Promise<void>;
}

/**
 * Keys reach storage from requests (a `book_id`, a user id), so they are limited to the id
 * alphabet: no `/`, `.` or anything else that could name a path outside the store.
 */
export function assertSafeKey(key: string): void {
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(key)) {
    throw new Error(`Unsafe storage key: ${JSON.stringify(key)}`);
  }
}

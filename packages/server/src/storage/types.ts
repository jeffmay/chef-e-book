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

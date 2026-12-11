/**
 * Short-lived, single-use values (WebAuthn challenges, authorization codes) kept in memory.
 *
 * They live only as long as the process and are not shared between instances, so a login must
 * finish on the instance it started on. Swap this for a shared store to run several instances.
 */
export class EphemeralStore<T> {
  private readonly entries = new Map<string, { value: T; expires_at: number }>();
  private readonly now: () => number;

  constructor(now: () => number = Date.now) {
    this.now = now;
  }

  put(key: string, value: T, ttlMs: number): void {
    this.sweep();
    this.entries.set(key, { value, expires_at: this.now() + ttlMs });
  }

  /** The value, if it has not expired. It stays available. */
  peek(key: string): T | undefined {
    const entry = this.entries.get(key);
    if (entry === undefined) return undefined;
    if (entry.expires_at <= this.now()) {
      this.entries.delete(key);
      return undefined;
    }
    return entry.value;
  }

  /** The value, if it has not expired, removed so it can never be used again. */
  take(key: string): T | undefined {
    const value = this.peek(key);
    this.entries.delete(key);
    return value;
  }

  private sweep(): void {
    const now = this.now();
    for (const [key, entry] of this.entries) {
      if (entry.expires_at <= now) this.entries.delete(key);
    }
  }
}

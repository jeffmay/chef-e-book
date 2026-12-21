/**
 * Short-lived, single-use values (WebAuthn challenges, authorization codes).
 *
 * The contract every implementation keeps:
 * - a value is readable until `ttlMs` after it was put, and reads as absent after that;
 * - `peek` leaves the value in place;
 * - `take` is atomic and single-use: of several callers racing for one key, exactly one gets the
 *   value, and the value is never readable again;
 * - putting a key again replaces its value and its expiry.
 *
 * The methods are async so a shared store (a database, a cache) can implement them; values are
 * encoded with the `Codec` given to `Coordination.ephemeral`, which an in-process store ignores.
 */
export type EphemeralStore<T> = {
  put(key: string, value: T, ttlMs: number): Promise<void>;
  /** The value, if it has not expired. It stays available. */
  peek(key: string): Promise<T | undefined>;
  /** The value, if it has not expired, removed so it can never be used again. */
  take(key: string): Promise<T | undefined>;
};

/**
 * Values kept in this process only: a value put on one instance cannot be taken on another, so a
 * login must finish on the instance it started on. The codec is not needed here.
 */
export class MemoryEphemeralStore<T> implements EphemeralStore<T> {
  private readonly entries = new Map<string, { value: T; expires_at: number }>();
  private readonly now: () => number;

  constructor(now: () => number = Date.now) {
    this.now = now;
  }

  async put(key: string, value: T, ttlMs: number): Promise<void> {
    this.sweep();
    this.entries.set(key, { value, expires_at: this.now() + ttlMs });
  }

  async peek(key: string): Promise<T | undefined> {
    return this.read(key);
  }

  // No `await` between reading and deleting, so two takers can never both see the value.
  async take(key: string): Promise<T | undefined> {
    const value = this.read(key);
    this.entries.delete(key);
    return value;
  }

  private read(key: string): T | undefined {
    const entry = this.entries.get(key);
    if (entry === undefined) return undefined;
    if (entry.expires_at <= this.now()) {
      this.entries.delete(key);
      return undefined;
    }
    return entry.value;
  }

  private sweep(): void {
    const now = this.now();
    for (const [key, entry] of this.entries) {
      if (entry.expires_at <= now) this.entries.delete(key);
    }
  }
}

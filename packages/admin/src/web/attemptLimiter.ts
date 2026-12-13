export type AttemptLimiterOptions = {
  /** Failures allowed within `windowMs` before the key is locked. */
  max: number;
  windowMs: number;
  now?: () => number;
};

/**
 * Counts failed attempts per key (a username, an address) and locks a key that fails `max` times
 * within `windowMs`, until the oldest failure is older than the window. In memory: each instance
 * counts on its own, and a restart forgets.
 */
export class AttemptLimiter {
  readonly #failures = new Map<string, number[]>();
  readonly #options: Required<AttemptLimiterOptions>;

  constructor(options: AttemptLimiterOptions) {
    this.#options = { now: Date.now, ...options };
  }

  #recent(key: string): number[] {
    const since = this.#options.now() - this.#options.windowMs;
    const recent = (this.#failures.get(key) ?? []).filter((at) => at > since);
    if (recent.length === 0) this.#failures.delete(key);
    else this.#failures.set(key, recent);
    return recent;
  }

  blocked(key: string): boolean {
    return this.#recent(key).length >= this.#options.max;
  }

  fail(key: string): void {
    this.#failures.set(key, [...this.#recent(key), this.#options.now()]);
  }

  reset(key: string): void {
    this.#failures.delete(key);
  }
}

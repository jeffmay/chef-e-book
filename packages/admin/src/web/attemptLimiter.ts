export type AttemptLimiterOptions = {
  /** Failures allowed within `windowMs` before the key is locked. */
  max: number;
  windowMs: number;
  now?: () => number;
};

/**
 * Counts failed attempts per key (a username, an address) and locks a key that fails `max` times
 * within `windowMs`, until the oldest failure is older than the window.
 *
 * The contract every implementation keeps: a key is `blocked` once `max` failures fall within the
 * last `windowMs` (a failure exactly `windowMs` old no longer counts); failures older than that
 * are forgotten; `reset` forgets a key's failures; keys are independent. The methods are async so
 * a shared store can implement them.
 */
export type AttemptLimiter = {
  blocked(key: string): Promise<boolean>;
  fail(key: string): Promise<void>;
  reset(key: string): Promise<void>;
};

/** Makes the limiter for a namespace (`console-login-username`, …). Tests and one instance use memory. */
export type AttemptLimiterFactory = (
  namespace: string,
  options: AttemptLimiterOptions,
) => AttemptLimiter;

/** In memory: each instance counts on its own, and a restart forgets. */
export class MemoryAttemptLimiter implements AttemptLimiter {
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

  async blocked(key: string): Promise<boolean> {
    return this.#recent(key).length >= this.#options.max;
  }

  async fail(key: string): Promise<void> {
    this.#failures.set(key, [...this.#recent(key), this.#options.now()]);
  }

  async reset(key: string): Promise<void> {
    this.#failures.delete(key);
  }
}

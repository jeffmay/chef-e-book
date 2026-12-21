/**
 * Runs async work one at a time per key, so two requests for the same user (or book) cannot both
 * read, change and save it and lose one of the changes.
 *
 * The contract every implementation keeps:
 * - work for one key runs serially, in the order `run` was called;
 * - work for different keys runs together;
 * - work that fails (throws or rejects) leaves the key usable, and the failure reaches its caller;
 * - work holding one key may take a different key (the user lock, then the usernames lock), but the
 *   same key is not re-entrant: asking for it from inside its own work waits forever.
 */
export type KeyedLock = {
  run<T>(key: string, work: () => Promise<T>): Promise<T>;
};

/**
 * In-process locks: enough for one server instance. Several instances sharing a store need a lock
 * they all see, behind the same `KeyedLock` interface.
 */
export class MemoryKeyedLock implements KeyedLock {
  private readonly tails = new Map<string, Promise<unknown>>();

  async run<T>(key: string, work: () => Promise<T>): Promise<T> {
    const previous = this.tails.get(key) ?? Promise.resolve();
    const result = previous.then(work, work);
    const tail = result.catch(() => undefined);
    this.tails.set(key, tail);
    try {
      return await result;
    } finally {
      if (this.tails.get(key) === tail) this.tails.delete(key);
    }
  }
}

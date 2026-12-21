/** Runs at most `max` tasks at once; the rest wait their turn in the order they arrived. */
export function createLimiter(max: number): <T>(task: () => Promise<T>) => Promise<T> {
  // With no slot to hand over, every task would wait for ever
  if (!Number.isInteger(max) || max < 1) {
    throw new RangeError(`A limiter needs a whole number of slots of at least 1, not ${max}.`);
  }
  let active = 0;
  const waiting: (() => void)[] = [];

  return async <T>(task: () => Promise<T>): Promise<T> => {
    if (active >= max) {
      // The task that finishes hands its slot straight over, so `active` does not change
      await new Promise<void>((resolve) => waiting.push(resolve));
    } else {
      active++;
    }
    try {
      return await task();
    } finally {
      const next = waiting.shift();
      if (next) next();
      else active--;
    }
  };
}

import { describe, expect, it } from "vitest";
import { createLimiter } from "../limiter.ts";

describe("createLimiter", () => {
  it("runs no more than the limit at once, in the order tasks arrived", async () => {
    const limit = createLimiter(2);
    const started: number[] = [];
    const finish: (() => void)[] = [];
    const tasks = [1, 2, 3].map((n) =>
      limit(
        () =>
          new Promise<void>((resolve) => {
            started.push(n);
            finish.push(resolve);
          }),
      ),
    );

    expect(started).toEqual([1, 2]);
    finish[0]?.();
    await tasks[0];
    expect(started).toEqual([1, 2, 3]);
    finish[1]?.();
    finish[2]?.();
    await Promise.all(tasks);
  });

  it.each([0, -1, 1.5, Number.NaN])("refuses a limit of %s", (max) => {
    expect(() => createLimiter(max)).toThrow(RangeError);
  });
});

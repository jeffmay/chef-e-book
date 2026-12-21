import type { AttemptLimiter } from "@recipe-book/admin";
import { describe, expect, it } from "vitest";
import { FakeBlobs } from "../../testing/fakeBlobs.ts";
import { createBlobCoordination } from "../blobs/blobCoordination.ts";
import { createBlobsVersionedStore } from "../blobs/versionedStore.ts";

type Made = { limiter: AttemptLimiter; clock: { now: number } };

const MAX = 3;
const WINDOW_MS = 1000;

/**
 * The shared-store limiters run the same suite as `packages/admin`'s memory one
 * (`attemptLimiterContract.test.ts` there): keep the two in step.
 */
const IMPLEMENTATIONS = [
  [
    "createBlobCoordination().limiter",
    (): Made => {
      const clock = { now: 10_000 };
      const coordination = createBlobCoordination(
        createBlobsVersionedStore(new FakeBlobs({ yields: 2 })),
        { now: () => clock.now },
      );
      return { limiter: coordination.limiter("test", { max: MAX, windowMs: WINDOW_MS }), clock };
    },
  ],
] as const;

describe.each(IMPLEMENTATIONS)("AttemptLimiter contract: %s", (_name, make) => {
  it("blocks a key only once it has failed `max` times", async () => {
    const { limiter } = make();
    for (let i = 0; i < MAX - 1; i++) await limiter.fail("k");
    expect(await limiter.blocked("k")).toBe(false);
    await limiter.fail("k");
    expect(await limiter.blocked("k")).toBe(true);
  });

  it("keeps keys apart", async () => {
    const { limiter } = make();
    for (let i = 0; i < MAX; i++) await limiter.fail("a");
    expect(await limiter.blocked("a")).toBe(true);
    expect(await limiter.blocked("b")).toBe(false);
  });

  it("unblocks when the oldest failure leaves the window", async () => {
    const { limiter, clock } = make();
    await limiter.fail("k");
    clock.now += 400;
    await limiter.fail("k");
    clock.now += 400;
    await limiter.fail("k");
    expect(await limiter.blocked("k")).toBe(true);
    clock.now += 199;
    expect(await limiter.blocked("k")).toBe(true);
    clock.now += 1;
    expect(await limiter.blocked("k")).toBe(false);
  });

  it("forgets every failure on reset", async () => {
    const { limiter } = make();
    for (let i = 0; i < MAX; i++) await limiter.fail("k");
    await limiter.reset("k");
    expect(await limiter.blocked("k")).toBe(false);
    await limiter.fail("k");
    expect(await limiter.blocked("k")).toBe(false);
  });

  it("does not count failures made before the window", async () => {
    const { limiter, clock } = make();
    for (let i = 0; i < MAX - 1; i++) await limiter.fail("k");
    clock.now += WINDOW_MS;
    await limiter.fail("k");
    expect(await limiter.blocked("k")).toBe(false);
  });
});

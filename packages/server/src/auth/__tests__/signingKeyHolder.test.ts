import { describe, expect, it, vi } from "vitest";
import { openSigningKeyHolder } from "../signingKeyHolder.ts";
import { SigningKeyRing } from "../signingKeys.ts";

const HOUR = 60 * 60 * 1000;

function loader() {
  const clock = { now: 1_800_000_000_000 };
  const state = { fail: false, loads: 0 };
  const rings: SigningKeyRing[] = [];
  const load = vi.fn(async () => {
    state.loads += 1;
    if (state.fail) throw new Error("store down");
    const ring = SigningKeyRing.generate(clock.now);
    rings.push(ring);
    return ring;
  });
  const log = vi.fn();
  const open = () => openSigningKeyHolder(load, { refresh_ms: HOUR, now: () => clock.now, log });
  return { clock, state, rings, load, log, open };
}

describe("openSigningKeyHolder", () => {
  it("loads the keys once at the start and serves them", async () => {
    const { open, rings, load } = loader();
    const holder = await open();
    expect(holder.ring()).toBe(rings[0]);
    expect(load).toHaveBeenCalledOnce();
  });

  it("does not load again until the keys are older than refresh_ms", async () => {
    const { open, clock, rings, load } = loader();
    const holder = await open();
    clock.now += HOUR - 1;
    await holder.refreshIfStale();
    expect(load).toHaveBeenCalledOnce();
    clock.now += 1;
    await holder.refreshIfStale();
    expect(load).toHaveBeenCalledTimes(2);
    expect(holder.ring()).toBe(rings[1]);
  });

  it("shares one load between callers that ask at once", async () => {
    const { open, clock, load } = loader();
    const holder = await open();
    clock.now += HOUR;
    await Promise.all([holder.refreshIfStale(), holder.refreshIfStale(), holder.refresh()]);
    expect(load).toHaveBeenCalledTimes(2);
  });

  it("keeps the keys in use when a load fails, logs it, and waits before trying again", async () => {
    const { open, clock, state, rings, load, log } = loader();
    const holder = await open();
    clock.now += HOUR;
    state.fail = true;
    await holder.refreshIfStale();
    expect(holder.ring()).toBe(rings[0]);
    expect(log).toHaveBeenCalledOnce();

    await holder.refreshIfStale();
    expect(load).toHaveBeenCalledTimes(2); // still within the retry wait: no third try
    clock.now += 5000;
    state.fail = false;
    await holder.refreshIfStale();
    expect(holder.ring()).toBe(rings[1]);
  });

  it("rejects from refresh() so a timer can report it, and keeps the old keys", async () => {
    const { open, state, rings } = loader();
    const holder = await open();
    state.fail = true;
    await expect(holder.refresh()).rejects.toThrow("store down");
    expect(holder.ring()).toBe(rings[0]);
    state.fail = false;
    await holder.refresh();
    expect(holder.ring()).toBe(rings[1]);
  });

  it("rejects when the first load fails", async () => {
    const { open, state } = loader();
    state.fail = true;
    await expect(open()).rejects.toThrow("store down");
  });
});

import { NUDGE_HEADER, nudgeKey, signNudge, signWake, WAKE_HEADER } from "@recipe-book/shared";
import { describe, expect, it, vi } from "vitest";
import { createWakeRelayHandler, REWAKE_MS } from "../wakeRelay.ts";

const KEY = nudgeKey("aiw_secret");
const NOW = 1_800_000_000_000;
const TARGET = "https://sleeper.example.ts.net/";
const HEARTBEAT = { loaded_models: ["gemma4"], running: [] };

/** A relay in front of a machine that is asleep until `machine.answer` is set. */
function relay(wake: () => Promise<void> = () => Promise.resolve()) {
  const clock = { now: NOW };
  const machine: { answer: (() => Response) | undefined; nudges: string[] } = {
    answer: undefined,
    nudges: [],
  };
  const woken = vi.fn(wake);
  const handler = createWakeRelayHandler({
    key: KEY,
    targetUrl: TARGET,
    wake: woken,
    now: () => clock.now,
    fetch: (input, init) => {
      const request = new Request(input, init);
      machine.nudges.push(request.headers.get(NUDGE_HEADER) ?? "");
      return machine.answer === undefined
        ? Promise.reject(new Error("Timed out"))
        : Promise.resolve(machine.answer());
    },
  });
  const nudge = (options: { wake?: boolean; method?: string; signature?: string } = {}) =>
    handler(
      new Request("http://relay/", {
        method: options.method ?? "POST",
        headers: {
          [NUDGE_HEADER]: options.signature ?? signNudge(KEY, clock.now),
          ...(options.wake === true && { [WAKE_HEADER]: signWake(KEY, clock.now) }),
        },
      }),
    );
  return { clock, machine, woken, nudge };
}

describe("the wake relay", () => {
  it("passes a nudge on to a machine that is awake, and its answer back, waking nothing", async () => {
    const { machine, woken, nudge } = relay();
    machine.answer = () => Response.json(HEARTBEAT);

    const response = await nudge({ wake: true });

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual(HEARTBEAT);
    expect(machine.nudges).toEqual([signNudge(KEY, NOW)]);
    expect(woken).not.toHaveBeenCalled();
  });

  it("says a machine that does not answer is asleep, and leaves it so unless asked", async () => {
    const { woken, nudge } = relay();

    const response = await nudge();

    expect(await response.json()).toEqual({ asleep: true, waking: false });
    expect(woken).not.toHaveBeenCalled();
  });

  it("wakes it when asked, and not again for a while", async () => {
    const { clock, woken, nudge } = relay();

    expect(await (await nudge({ wake: true })).json()).toEqual({ asleep: true, waking: true });
    clock.now += REWAKE_MS - 1;
    expect(await (await nudge({ wake: true })).json()).toEqual({ asleep: true, waking: true });
    expect(woken).toHaveBeenCalledTimes(1);

    clock.now += 1;
    await nudge({ wake: true });
    expect(woken).toHaveBeenCalledTimes(2);
  });

  it("does not wake a machine that answers with an error", async () => {
    const { machine, woken, nudge } = relay();
    machine.answer = () => new Response(null, { status: 502 });

    expect((await nudge({ wake: true })).status).toBe(502);
    expect(woken).not.toHaveBeenCalled();
  });

  it("answers 502 when the wake cannot be sent, and tries again next time", async () => {
    const { woken, nudge } = relay(() => Promise.reject(new Error("UpSnap is down")));

    expect((await nudge({ wake: true })).status).toBe(502);
    expect((await nudge({ wake: true })).status).toBe(502);
    expect(woken).toHaveBeenCalledTimes(2);
  });

  it("does nothing for anyone without the key", async () => {
    const { machine, woken, nudge } = relay();

    const other = signNudge(nudgeKey("aiw_other"), NOW);
    expect((await nudge({ signature: other, wake: true })).status).toBe(401);
    expect((await nudge({ signature: "", wake: true })).status).toBe(401);
    expect((await nudge({ method: "GET", wake: true })).status).toBe(401);
    expect(machine.nudges).toEqual([]);
    expect(woken).not.toHaveBeenCalled();
  });
});

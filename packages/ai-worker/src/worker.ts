import type { AiRunner } from "@recipe-book/ai";
import type { ClaimedRequest, HeartbeatRequest } from "@recipe-book/shared";
import { runClaimedRequest } from "./runRequest.ts";
import { WorkerApiError, type WorkerServerApi } from "./serverApi.ts";

export type WorkerOptions = {
  api: WorkerServerApi;
  /** The runner for each model this worker serves, by the model's name. */
  runners: ReadonlyMap<string, AiRunner>;
  maxConcurrency: number;
  heartbeatMs: number;
  /** How long one claim waits for work. */
  claimWaitMs: number;
  /**
   * Whether something calls `nudge` when the server says there is work. If the server says it will,
   * an idle worker stops asking, and only checks in every `idleCheckMs`.
   */
  nudgeable?: boolean;
  idleCheckMs?: number;
  /** Waits before asking again after the server could not be reached, doubling to `maxBackoffMs`. */
  backoffMs?: number;
  maxBackoffMs?: number;
  now?: () => number;
  log?: (message: string, detail?: unknown) => void;
};

/** Waits `ms`, or until `signal` aborts. */
function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    signal.addEventListener(
      "abort",
      () => {
        clearTimeout(timer);
        resolve();
      },
      { once: true },
    );
  });
}

/**
 * Something to wait for: `wait` ends once `ring` has been called since `count` gave `seen`, so a
 * ring that comes before the wait is not lost, or after `ms`, or when `signal` aborts.
 */
function bell(): {
  count(): number;
  ring(): void;
  wait(seen: number, signal: AbortSignal, ms?: number): Promise<void>;
} {
  let rings = 0;
  const waiting = new Set<() => void>();
  return {
    count: () => rings,
    ring() {
      rings += 1;
      for (const wake of [...waiting]) wake();
    },
    wait(seen, signal, ms) {
      return new Promise((resolve) => {
        if (rings !== seen || signal.aborted) return resolve();
        const wake = () => {
          clearTimeout(timer);
          waiting.delete(wake);
          signal.removeEventListener("abort", wake);
          resolve();
        };
        const timer = ms === undefined ? undefined : setTimeout(wake, ms);
        waiting.add(wake);
        signal.addEventListener("abort", wake);
      });
    },
  };
}

/**
 * A worker: it tells the server it is alive, pulls requests it can run, runs them with the models
 * it serves, and posts the answers. `run` ends when `signal` aborts (after giving back what it was
 * running, so another worker can take it over) or rejects with the `WorkerApiError` when the server
 * refuses its secret, which waiting will not fix.
 *
 * A nudgeable worker whose server holds an address for it sends nothing while it has nothing to do:
 * `nudge` makes it ask for work, and answers what a heartbeat would.
 */
export function createWorker(options: WorkerOptions): {
  run(signal: AbortSignal): Promise<void>;
  nudge(): Promise<HeartbeatRequest>;
} {
  const { api, runners, maxConcurrency, heartbeatMs, claimWaitMs } = options;
  const now = options.now ?? Date.now;
  const log = options.log ?? (() => undefined);
  const backoffMs = options.backoffMs ?? 1000;
  const maxBackoffMs = options.maxBackoffMs ?? 30_000;
  const nudgeable = options.nudgeable ?? false;
  const idleCheckMs = options.idleCheckMs ?? 60 * 60_000;

  /** Whether the server said it nudges this worker, so it need not ask while idle. */
  let nudged = false;
  /** There may be work: a nudge, a request finished, or the server stopped nudging. */
  const work = bell();
  /** There is something to report: a request started. */
  const busy = bell();
  /** The server has answered a heartbeat, so it is known whether it nudges. */
  let contacted = bell();

  /** What is running now, with what stops it. */
  const running = new Map<string, AbortController>();
  /** Why each request was stopped before it finished, when it was told to. */
  const cancelled = new Set<string>();
  const tasks = new Set<Promise<void>>();
  const slotWaiters: (() => void)[] = [];
  /** The refusal that ended the run, and what ends the loops when it happens. */
  let fatal: WorkerApiError | undefined;
  let stopLoops = new AbortController();

  function freeSlot(): void {
    slotWaiters.shift()?.();
  }

  async function slotAvailable(signal: AbortSignal): Promise<void> {
    while (running.size >= maxConcurrency && !signal.aborted) {
      await new Promise<void>((resolve) => {
        slotWaiters.push(resolve);
        signal.addEventListener("abort", () => resolve(), { once: true });
      });
    }
  }

  async function loadedModelNames(): Promise<string[]> {
    const names = new Set<string>();
    // One engine serves every runner, so any of them can say what it holds
    const [any] = runners.values();
    for (const model of (await any?.loadedModels()) ?? []) names.add(model.name);
    return [...names];
  }

  async function execute(claimed: ClaimedRequest, signal: AbortSignal): Promise<void> {
    const controller = new AbortController();
    running.set(claimed.id, controller);
    busy.ring();
    try {
      const runner = runners.get(claimed.model);
      const result =
        runner === undefined
          ? {
              error_reason: "unavailable" as const,
              error: `This worker does not serve the model ${claimed.model}.`,
              steps: [],
            }
          : await runClaimedRequest(claimed, runner, controller.signal, now);
      if (signal.aborted || cancelled.has(claimed.id)) return;
      try {
        if (!(await api.answer(claimed.id, result))) {
          log(`The server did not take the answer to ${claimed.id}; another worker's came first.`);
        }
      } catch (error) {
        if (error instanceof WorkerApiError && error.kind === "unauthorized") throw error;
        // The answer is lost; giving the request back lets another try (or this one, again)
        log(`Could not post the answer to ${claimed.id}:`, error);
        await api.release(claimed.id).catch(() => undefined);
      }
    } catch (error) {
      // Reached only for a refused secret or a stop: the loops below see the same and end
      if (!(error instanceof WorkerApiError)) {
        // Aborted by a stop or a cancel
        if (!controller.signal.aborted && !signal.aborted) log("A request failed:", error);
      } else {
        fatal ??= error;
        stopLoops.abort();
      }
    } finally {
      running.delete(claimed.id);
      cancelled.delete(claimed.id);
      freeSlot();
      work.ring();
    }
  }

  async function heartbeatLoop(signal: AbortSignal): Promise<void> {
    while (!signal.aborted) {
      const seen = busy.count();
      try {
        const reply = await api.heartbeat(
          { loaded_models: await loadedModelNames(), running: [...running.keys()] },
          signal,
        );
        const { cancel } = reply;
        const quiet = nudgeable && reply.nudged === true;
        if (quiet !== nudged) {
          nudged = quiet;
          work.ring();
        }
        contacted.ring();
        for (const id of cancel) {
          cancelled.add(id);
          running.get(id)?.abort();
        }
      } catch (error) {
        if (signal.aborted) return;
        if (error instanceof WorkerApiError && error.kind === "unauthorized") throw error;
        log("Could not send a heartbeat:", error);
      }
      // With nothing running and a server that will nudge, there is nothing to say until then
      if (nudged && running.size === 0) await busy.wait(seen, signal, idleCheckMs);
      else await sleep(heartbeatMs, signal);
    }
  }

  async function claimLoop(signal: AbortSignal): Promise<void> {
    let wait = backoffMs;
    // Otherwise a nudged worker would start with one long wait it has no need of
    if (nudgeable) await contacted.wait(0, signal);
    while (!signal.aborted) {
      await slotAvailable(signal);
      if (signal.aborted) return;
      const seen = work.count();
      try {
        const claimed = await api.claim(nudged ? 0 : claimWaitMs, signal);
        wait = backoffMs;
        if (claimed === undefined) {
          if (nudged) await work.wait(seen, signal);
          continue;
        }
        const task = execute(claimed, signal);
        tasks.add(task);
        void task.finally(() => tasks.delete(task));
      } catch (error) {
        if (signal.aborted) return;
        if (error instanceof WorkerApiError && error.kind === "unauthorized") throw error;
        log(`Could not ask for work; trying again in ${wait} ms:`, error);
        await sleep(wait, signal);
        wait = Math.min(wait * 2, maxBackoffMs);
      }
    }
  }

  return {
    async nudge() {
      work.ring();
      return { loaded_models: await loadedModelNames(), running: [...running.keys()] };
    },
    async run(signal) {
      fatal = undefined;
      nudged = false;
      contacted = bell();
      stopLoops = new AbortController();
      const stop = AbortSignal.any([signal, stopLoops.signal]);
      const loops = [heartbeatLoop(stop), claimLoop(stop)].map((loop) =>
        loop.catch((error: unknown) => {
          if (error instanceof WorkerApiError) fatal ??= error;
          stopLoops.abort();
        }),
      );
      await Promise.all(loops);
      // Stopping: what is half done goes back in the queue for another worker
      for (const [id, controller] of running) {
        controller.abort();
        await api.release(id).catch((error: unknown) => log(`Could not give back ${id}:`, error));
      }
      await Promise.allSettled([...tasks]);
      if (fatal !== undefined) throw fatal;
    },
  };
}

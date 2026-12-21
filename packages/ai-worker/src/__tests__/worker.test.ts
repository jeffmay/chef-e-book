import { AiRunnerError, type AiRunner } from "@recipe-book/ai";
import { fakeRunner, organizeEveryItem } from "@recipe-book/ai/testing";
import type { AnswerRequest, ClaimedRequest, HeartbeatRequest } from "@recipe-book/shared";
import { afterEach, describe, expect, it, vi } from "vitest";
import { WorkerApiError, type WorkerServerApi } from "../serverApi.ts";
import { createWorker, type WorkerOptions } from "../worker.ts";

const request = (id: string, model = "fake"): ClaimedRequest => ({
  id,
  job_id: "j1",
  kind: "organize_ingredients",
  model,
  payload: {
    items: [{ id: "i", name: "Cheddar Cheese", candidates: [{ id: "c", name: "Cheese" }] }],
  },
  attempts: 1,
});

/** A server that hands out `queue` in order and records what the worker does. */
function fakeServer(queue: ClaimedRequest[] = []) {
  const calls = {
    heartbeats: [] as HeartbeatRequest[],
    answers: [] as { id: string; answer: AnswerRequest }[],
    released: [] as string[],
  };
  const state = {
    cancel: [] as string[],
    unauthorized: false,
    claimError: undefined as Error | undefined,
    accept: true,
    claims: 0,
  };
  const api: WorkerServerApi = {
    async claim(waitMs, signal) {
      state.claims++;
      if (state.unauthorized) throw new WorkerApiError("unauthorized", "refused");
      if (state.claimError !== undefined) throw state.claimError;
      const next = queue.shift();
      if (next !== undefined) return next;
      // An empty queue holds the claim until the worker stops, as a long poll does
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, Math.min(waitMs, 20));
        signal?.addEventListener("abort", () => {
          clearTimeout(timer);
          resolve();
        });
      });
      return undefined;
    },
    async heartbeat(heartbeat) {
      if (state.unauthorized) throw new WorkerApiError("unauthorized", "refused");
      calls.heartbeats.push(heartbeat);
      const cancel = state.cancel.filter((id) => heartbeat.running.includes(id));
      return { cancel };
    },
    async answer(id, answer) {
      calls.answers.push({ id, answer });
      return state.accept;
    },
    async release(id) {
      calls.released.push(id);
      return true;
    },
  };
  return { api, calls, state, queue };
}

async function waitFor(condition: () => boolean, what: string): Promise<void> {
  for (let i = 0; i < 400; i++) {
    if (condition()) return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error(`Timed out waiting for ${what}`);
}

const running: { stop: () => Promise<void> }[] = [];
afterEach(async () => {
  await Promise.all(running.splice(0).map((worker) => worker.stop()));
});

/** Starts a worker; `stop()` ends it and says how it ended. */
function start(server: ReturnType<typeof fakeServer>, options: Partial<WorkerOptions> = {}) {
  const { runner } = fakeRunner(organizeEveryItem);
  const stopSignal = new AbortController();
  const logs: string[] = [];
  const worker = createWorker({
    api: server.api,
    runners: new Map([["fake", runner]]),
    maxConcurrency: 1,
    heartbeatMs: 10,
    claimWaitMs: 1000,
    backoffMs: 5,
    maxBackoffMs: 20,
    log: (message) => logs.push(message),
    ...options,
  });
  const done = worker.run(stopSignal.signal).then(
    () => undefined,
    (error: unknown) => error,
  );
  const handle = {
    logs,
    done,
    stop: async () => {
      stopSignal.abort();
      return void (await done);
    },
  };
  running.push(handle);
  return handle;
}

describe("the worker", () => {
  it("runs what it claims and posts the answer with its steps", async () => {
    const server = fakeServer([request("r1")]);
    start(server);

    await waitFor(() => server.calls.answers.length === 1, "an answer");

    expect(server.calls.answers[0]).toMatchObject({
      id: "r1",
      answer: {
        answer: { suggestions: [{ item_id: "i", decision: "existing" }], skipped: [] },
        steps: [{ model: "fake", prompt_tokens: 100 }],
      },
    });
  });

  it("sends heartbeats with what its model server holds and what it is running", async () => {
    const server = fakeServer();
    start(server);

    await waitFor(() => server.calls.heartbeats.length >= 2, "two heartbeats");

    expect(server.calls.heartbeats[0]).toEqual({ loaded_models: ["fake"], running: [] });
  });

  it("runs no more at once than it may, and the next as one finishes", async () => {
    const release: (() => void)[] = [];
    let active = 0;
    let peak = 0;
    const { runner } = fakeRunner(async () => {
      active++;
      peak = Math.max(peak, active);
      await new Promise<void>((resolve) => release.push(resolve));
      active--;
      return { answers: [] };
    });
    const server = fakeServer([request("r1"), request("r2"), request("r3")]);
    start(server, { runners: new Map([["fake", runner]]), maxConcurrency: 2 });

    await waitFor(() => release.length === 2, "two running");
    await new Promise((resolve) => setTimeout(resolve, 40));
    expect(release).toHaveLength(2);
    expect(server.queue).toHaveLength(1);

    release[0]?.();
    await waitFor(() => release.length === 3, "the third to start");
    release.forEach((go) => go());
    await waitFor(() => server.calls.answers.length === 3, "every answer");
    expect(peak).toBe(2);
  });

  it("answers a request for a model it does not serve with a failure, not silence", async () => {
    const server = fakeServer([request("r1", "other")]);
    start(server);

    await waitFor(() => server.calls.answers.length === 1, "an answer");

    expect(server.calls.answers[0]?.answer).toMatchObject({
      error_reason: "unavailable",
      error: expect.stringContaining("other"),
      steps: [],
    });
  });

  it("stops what the server says to cancel, and posts nothing for it", async () => {
    let started = false;
    const { runner } = fakeRunner(
      () => new Promise(() => undefined), // never answers; only a cancel ends it
    );
    const patient: AiRunner = {
      ...runner,
      generateObject: (generate) => {
        started = true;
        return new Promise((_, reject) => {
          generate.signal?.addEventListener("abort", () => reject(generate.signal?.reason));
        });
      },
    };
    const server = fakeServer([request("r1"), request("r2")]);
    start(server, { runners: new Map([["fake", patient]]), maxConcurrency: 2 });
    await waitFor(() => started, "a request to start");
    await waitFor(
      () => server.calls.heartbeats.some((beat) => beat.running.includes("r1")),
      "a heartbeat naming it",
    );

    server.state.cancel = ["r1"];

    await waitFor(
      () => server.calls.heartbeats.at(-1)?.running.includes("r1") === false,
      "r1 to stop",
    );
    expect(server.calls.answers.map((a) => a.id)).not.toContain("r1");
  });

  it("gives back what is running when it is stopped, and does not post it", async () => {
    let started = false;
    const patient: AiRunner = {
      ...fakeRunner(() => undefined).runner,
      generateObject: (generate) => {
        started = true;
        return new Promise((_, reject) => {
          generate.signal?.addEventListener("abort", () => reject(generate.signal?.reason));
        });
      },
    };
    const server = fakeServer([request("r1")]);
    const worker = start(server, { runners: new Map([["fake", patient]]) });
    await waitFor(() => started, "a request to start");

    await worker.stop();

    expect(server.calls.released).toEqual(["r1"]);
    expect(server.calls.answers).toEqual([]);
    expect(await worker.done).toBeUndefined();
  });

  it("gives a request back when it cannot post the answer", async () => {
    const server = fakeServer([request("r1")]);
    server.api.answer = async () => {
      throw new WorkerApiError("unavailable", "The server could not be reached.");
    };
    const worker = start(server);

    await waitFor(() => server.calls.released.includes("r1"), "the release");

    expect(worker.logs.some((line) => line.includes("Could not post the answer"))).toBe(true);
  });

  it("notes an answer another worker's got ahead of", async () => {
    const server = fakeServer([request("r1")]);
    server.state.accept = false;
    const worker = start(server);

    await waitFor(() => worker.logs.some((line) => line.includes("another worker's")), "the note");
  });

  it("carries on, asking again after a pause, when the server cannot be reached", async () => {
    const server = fakeServer([request("r1")]);
    server.state.claimError = new WorkerApiError("unavailable", "down");
    const worker = start(server);
    await waitFor(() => server.state.claims >= 3, "three tries");
    expect(worker.logs.filter((line) => line.includes("Could not ask for work"))).not.toHaveLength(
      0,
    );

    server.state.claimError = undefined;

    await waitFor(() => server.calls.answers.length === 1, "an answer once the server is back");
  });

  it("ends with the refusal when the server refuses its secret", async () => {
    const server = fakeServer();
    server.state.unauthorized = true;
    const worker = start(server);

    expect(await worker.done).toMatchObject({ name: "WorkerApiError", kind: "unauthorized" });
  });

  it("ends with the refusal when the secret is refused while answering", async () => {
    const server = fakeServer([request("r1")]);
    server.api.answer = async () => {
      throw new WorkerApiError("unauthorized", "refused");
    };
    const worker = start(server);

    expect(await worker.done).toMatchObject({ kind: "unauthorized" });
  });

  it("survives a heartbeat that fails", async () => {
    const server = fakeServer();
    const heartbeat = vi
      .fn<WorkerServerApi["heartbeat"]>()
      .mockRejectedValueOnce(new WorkerApiError("unavailable", "down"))
      .mockResolvedValue({ cancel: [] });
    server.api.heartbeat = heartbeat;
    const worker = start(server);

    await waitFor(() => heartbeat.mock.calls.length >= 3, "later heartbeats");
    expect(worker.logs.some((line) => line.includes("Could not send a heartbeat"))).toBe(true);
  });

  it("has a model failure answered by its reason", async () => {
    const { runner } = fakeRunner(() => {
      throw new AiRunnerError("timeout", "too slow");
    });
    const server = fakeServer([request("r1")]);
    start(server, { runners: new Map([["fake", runner]]) });

    await waitFor(() => server.calls.answers.length === 1, "an answer");

    // A timeout on one batch is skipped; the request still answers
    expect(server.calls.answers[0]?.answer.answer).toEqual({ suggestions: [], skipped: ["i"] });
  });
});

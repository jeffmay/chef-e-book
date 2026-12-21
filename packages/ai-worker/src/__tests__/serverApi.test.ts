import { describe, expect, it, vi } from "vitest";
import { createWorkerServerApi, WorkerApiError } from "../serverApi.ts";

type FetchInit = NonNullable<Parameters<typeof fetch>[1]>;

const CLAIMED = {
  id: "r1",
  job_id: "j1",
  kind: "organize_ingredients",
  model: "gemma4",
  payload: { items: [] },
  attempts: 1,
};

function api(respond: (url: string, init: FetchInit) => Response | Promise<Response>) {
  const send = vi.fn((url: string | URL | Request, init?: FetchInit) =>
    Promise.resolve(respond(String(url), init ?? {})),
  );
  return {
    send,
    api: createWorkerServerApi({
      url: "https://sync.example.com/",
      secret: "aiw_secret",
      fetch: send as typeof fetch,
    }),
  };
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

describe("the worker's server API", () => {
  it("claims with the secret, naming how long it will wait", async () => {
    const { api: worker, send } = api(() => json(CLAIMED));

    expect(await worker.claim(20_000)).toEqual(CLAIMED);

    const [url, init] = send.mock.calls[0] ?? [];
    expect(url).toBe("https://sync.example.com/ai/worker/claim");
    expect(init?.method).toBe("POST");
    expect(init?.headers).toMatchObject({ Authorization: "Bearer aiw_secret" });
    expect(JSON.parse(String(init?.body))).toEqual({ wait_ms: 20_000 });
  });

  it("answers undefined when there is nothing to claim", async () => {
    const { api: worker } = api(() => new Response(null, { status: 204 }));
    expect(await worker.claim(1000)).toBeUndefined();
  });

  it("sends a heartbeat and reads what to cancel", async () => {
    const { api: worker, send } = api(() => json({ cancel: ["r1"] }));

    expect(await worker.heartbeat({ loaded_models: ["gemma4"], running: ["r1", "r2"] })).toEqual({
      cancel: ["r1"],
    });
    expect(JSON.parse(String(send.mock.calls[0]?.[1]?.body))).toEqual({
      loaded_models: ["gemma4"],
      running: ["r1", "r2"],
    });
  });

  it("posts an answer and a release to the request's own address, saying whether they were taken", async () => {
    const { api: worker, send } = api((url) =>
      url.endsWith("/answer") ? json({ accepted: true }) : json({ released: false }),
    );

    expect(await worker.answer("r 1", { answer: {}, steps: [] })).toBe(true);
    expect(await worker.release("r 1")).toBe(false);

    expect(send.mock.calls.map(([url]) => url)).toEqual([
      "https://sync.example.com/ai/worker/requests/r%201/answer",
      "https://sync.example.com/ai/worker/requests/r%201/release",
    ]);
  });

  it("calls a 401 unauthorized, which waiting will not fix", async () => {
    const { api: worker } = api(() => json({ error: "no" }, 401));

    for (const call of [
      () => worker.claim(1000),
      () => worker.heartbeat({ loaded_models: [], running: [] }),
      () => worker.answer("r", { answer: {}, steps: [] }),
      () => worker.release("r"),
    ]) {
      await expect(call()).rejects.toMatchObject({ name: "WorkerApiError", kind: "unauthorized" });
    }
  });

  it.each([
    ["a server error", () => json({}, 503)],
    ["a body that is not JSON", () => new Response("<html>", { status: 200 })],
    ["a body that is not what was promised", () => json({ cancel: "all" })],
  ])("calls %s unavailable", async (_name, respond) => {
    const { api: worker } = api(respond);
    await expect(worker.heartbeat({ loaded_models: [], running: [] })).rejects.toMatchObject({
      kind: "unavailable",
    });
  });

  it("calls an unreachable server unavailable, and hands back a stop as it is", async () => {
    const down = createWorkerServerApi({
      url: "https://sync.example.com",
      secret: "aiw_secret",
      fetch: (() => Promise.reject(new TypeError("fetch failed"))) as typeof fetch,
    });
    const error = await down.claim(1000).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(WorkerApiError);
    expect(error).toMatchObject({ kind: "unavailable" });

    const stop = new AbortController();
    stop.abort(new Error("shutting down"));
    await expect(down.claim(1000, stop.signal)).rejects.toThrow("shutting down");
  });
});

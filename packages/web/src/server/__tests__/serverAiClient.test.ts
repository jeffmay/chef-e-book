import { fixedId, ServerUrl, UserId } from "@recipe-book/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { serverAi } from "../serverAiClient.ts";
import { userServerApi } from "../userServerClient.ts";

const SERVER = ServerUrl.type.assert("http://server.test");
const ADA = fixedId(UserId, "ada");
const fetchStub = vi.fn<typeof fetch>();
const ai = () => serverAi(userServerApi(SERVER, ADA));
const ORGANIZE = { items: [], job_id: "job-1" };

beforeEach(() => {
  fetchStub.mockReset();
  vi.stubGlobal("fetch", fetchStub);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("status", () => {
  it("returns the server's status, saying whether it runs jobs and needs a license", async () => {
    fetchStub.mockResolvedValue(
      Response.json({ available: true, engine: "ollama", jobs: true, license_required: true }),
    );

    await expect(ai().status()).resolves.toMatchObject({ available: true, license_required: true });
    expect(fetchStub.mock.calls[0]?.[0]).toBe("http://server.test/ai/status");
  });

  it("is unavailable, not rejected, when the server cannot be reached", async () => {
    fetchStub.mockRejectedValue(new TypeError("fetch failed"));

    await expect(ai().status()).resolves.toEqual({
      available: false,
      engine: "none",
      reason: "http://server.test could not be reached: fetch failed",
    });
  });
});

describe("steps", () => {
  it("posts a step for its job, with the session and the user it is for", async () => {
    const suggestions = [{ item_id: "a", decision: "existing", parent_id: "b" }];
    fetchStub.mockResolvedValue(Response.json({ suggestions }));
    const controller = new AbortController();

    await expect(ai().organizeIngredients(ORGANIZE, controller.signal)).resolves.toEqual({
      ok: true,
      value: { suggestions },
    });
    const [url, init] = fetchStub.mock.calls[0] ?? [];
    expect(url).toBe("http://server.test/ai/organize-ingredients");
    expect(init).toMatchObject({
      method: "POST",
      credentials: "include",
      body: JSON.stringify(ORGANIZE),
      signal: controller.signal,
      headers: { "X-Chefe-User": ADA },
    });
  });

  it("passes on why the server could not answer", async () => {
    fetchStub.mockResolvedValue(
      Response.json({ error: "An admin paused this AI job.", reason: "paused" }, { status: 409 }),
    );

    await expect(ai().organizeIngredients(ORGANIZE)).resolves.toEqual({
      ok: false,
      reason: "paused",
      message: "An admin paused this AI job.",
    });
  });

  it("says to log in again when the session cannot be refreshed", async () => {
    fetchStub.mockImplementation(async () =>
      Response.json({ error: "Log in to this server first." }, { status: 401 }),
    );

    await expect(ai().organizeIngredients(ORGANIZE)).resolves.toMatchObject({
      ok: false,
      reason: "logged_out",
      message: expect.stringContaining("Log in to http://server.test again"),
    });
    // The step, the refresh
    expect(fetchStub).toHaveBeenCalledTimes(2);
  });

  it("refuses an answer in the wrong shape", async () => {
    fetchStub.mockResolvedValue(Response.json({ suggestions: [{ item_id: "a" }] }));

    await expect(ai().organizeIngredients(ORGANIZE)).resolves.toMatchObject({
      ok: false,
      reason: "invalid_output",
    });
  });
});

describe("steps the server queues for workers", () => {
  afterEach(() => vi.useRealTimers());

  it("waits for the worker's answer, saying where the request is", async () => {
    vi.useFakeTimers();
    const suggestions = [{ item_id: "a", decision: "existing", parent_id: "b" }];
    const polls = [
      { id: "r1", state: "queued" },
      { id: "r1", state: "running" },
      { id: "r1", state: "done", answer: { suggestions } },
    ];
    fetchStub.mockImplementation(async (url) =>
      String(url).endsWith("/ai/organize-ingredients")
        ? Response.json({ request_id: "r1", state: "queued" }, { status: 202 })
        : Response.json(polls.shift()),
    );
    const states: string[] = [];

    const result = ai().organizeIngredients(ORGANIZE, undefined, (state) => states.push(state));
    await vi.advanceTimersByTimeAsync(5000);

    await expect(result).resolves.toEqual({ ok: true, value: { suggestions } });
    expect(states).toEqual(["queued", "running"]);
    expect(fetchStub.mock.calls.map(([url]) => String(url))).toEqual([
      "http://server.test/ai/organize-ingredients",
      "http://server.test/ai/requests/r1",
      "http://server.test/ai/requests/r1",
      "http://server.test/ai/requests/r1",
    ]);
  });

  it("passes on why a queued request failed", async () => {
    vi.useFakeTimers();
    fetchStub.mockImplementation(async (url) =>
      String(url).endsWith("/ai/organize-ingredients")
        ? Response.json({ request_id: "r1", state: "queued" }, { status: 202 })
        : Response.json({
            id: "r1",
            state: "failed",
            reason: "unavailable",
            error: "No AI worker is available for gemma4.",
          }),
    );

    const result = ai().organizeIngredients(ORGANIZE);
    await vi.advanceTimersByTimeAsync(2000);

    await expect(result).resolves.toEqual({
      ok: false,
      reason: "unavailable",
      message: "No AI worker is available for gemma4.",
    });
  });
});

describe("jobs", () => {
  it("starts a job for a book", async () => {
    fetchStub.mockResolvedValue(
      Response.json(
        { job_id: "job-1", group_name: "Ada", license_name: "unlimited" },
        { status: 201 },
      ),
    );

    await expect(
      ai().startJob({ kind: "organize_ingredients", book_id: "book-1" }),
    ).resolves.toEqual({
      ok: true,
      value: { job_id: "job-1", group_name: "Ada", license_name: "unlimited" },
    });
    expect(fetchStub.mock.calls[0]?.[0]).toBe("http://server.test/ai/jobs");
  });

  it("finishes a job, and only logs a failure to", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    fetchStub
      .mockResolvedValueOnce(Response.json({ state: "failed" }))
      .mockResolvedValueOnce(Response.json({ error: "No such job." }, { status: 404 }));

    await ai().finishJob("job-1", true);
    await ai().finishJob("job-2", false);

    expect(fetchStub.mock.calls[0]?.[0]).toBe("http://server.test/ai/jobs/job-1/finish");
    expect(fetchStub.mock.calls[0]?.[1]).toMatchObject({ body: '{"failed":true}' });
    expect(fetchStub.mock.calls[1]?.[1]).toMatchObject({ body: "{}" });
    expect(warn).toHaveBeenCalledOnce();
  });
});

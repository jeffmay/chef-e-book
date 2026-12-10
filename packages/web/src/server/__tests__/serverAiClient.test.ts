import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../config.ts", () => ({ SERVER_URL: "http://server.test" }));

const { fetchAiStatus, organizeIngredients } = await import("../serverAiClient.ts");

const fetchStub = vi.fn<typeof fetch>();

beforeEach(() => {
  fetchStub.mockReset();
  vi.stubGlobal("fetch", fetchStub);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("fetchAiStatus", () => {
  it("returns the server's status", async () => {
    fetchStub.mockResolvedValue(
      Response.json({ available: true, engine: "ollama", model: "qwen2.5:3b" }),
    );

    await expect(fetchAiStatus()).resolves.toMatchObject({ available: true });
    expect(fetchStub.mock.calls[0]?.[0]).toBe("http://server.test/ai/status");
  });

  it("is unavailable, not rejected, when the server cannot be reached", async () => {
    fetchStub.mockRejectedValue(new TypeError("fetch failed"));

    await expect(fetchAiStatus()).resolves.toEqual({
      available: false,
      engine: "none",
      reason: "The server could not be reached.",
    });
  });
});

describe("organizeIngredients", () => {
  it("posts the items and returns the suggestions", async () => {
    const suggestions = [{ item_id: "a", decision: "existing", parent_id: "b" }];
    fetchStub.mockResolvedValue(Response.json({ suggestions }));

    await expect(organizeIngredients({ items: [] })).resolves.toEqual({
      ok: true,
      value: { suggestions },
    });
    expect(fetchStub.mock.calls[0]?.[1]).toMatchObject({ method: "POST", body: '{"items":[]}' });
  });

  it("passes on why the model could not answer", async () => {
    fetchStub.mockResolvedValue(
      Response.json({ error: "Ollama did not answer.", reason: "timeout" }, { status: 503 }),
    );

    await expect(organizeIngredients({ items: [] })).resolves.toEqual({
      ok: false,
      reason: "timeout",
      message: "Ollama did not answer.",
    });
  });

  it("refuses an answer in the wrong shape", async () => {
    fetchStub.mockResolvedValue(Response.json({ suggestions: [{ item_id: "a" }] }));

    await expect(organizeIngredients({ items: [] })).resolves.toMatchObject({
      ok: false,
      reason: "invalid_output",
    });
  });
});

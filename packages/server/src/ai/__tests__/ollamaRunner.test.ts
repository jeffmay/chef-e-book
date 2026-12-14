import { Companion } from "@recipe-book/shared";
import { type } from "arktype";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createDisabledRunner } from "../aiRunner.ts";
import { createOllamaRunner, type OllamaRunnerOptions } from "../ollamaRunner.ts";

const Greeting = Companion("Greeting", type({ greeting: "string" }));
const REQUEST = { system: "Be brief.", prompt: "Greet me.", schema: Greeting };

const chatReply = (content: string) => Response.json({ message: { role: "assistant", content } });
const tagsReply = (...names: string[]) =>
  Response.json({ models: names.map((name) => ({ name })) });

function createRunner(fetchStub: typeof fetch, options: Partial<OllamaRunnerOptions> = {}) {
  return createOllamaRunner({
    url: "http://ollama.test/",
    model: "qwen2.5:3b",
    timeoutMs: 1000,
    maxConcurrency: 1,
    fetch: fetchStub,
    ...options,
  });
}

/** A fetch that only settles when its signal aborts. */
const hangingFetch: typeof fetch = (_input, init) =>
  new Promise((_resolve, reject) => {
    init?.signal?.addEventListener("abort", () => reject(new DOMException("Aborted")));
  });

function requestBody(fetchStub: ReturnType<typeof vi.fn<typeof fetch>>, call = 0): unknown {
  const body = fetchStub.mock.calls[call]?.[1]?.body;
  if (typeof body !== "string") throw new Error("Expected a string request body");
  return JSON.parse(body);
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("createOllamaRunner generateObject", () => {
  it("reports what each answer took, in milliseconds, for tracing", async () => {
    const fetchStub = vi.fn<typeof fetch>().mockResolvedValue(
      Response.json({
        message: { content: '{"greeting":"hi"}' },
        total_duration: 2_500_000_000,
        load_duration: 400_000_000,
        prompt_eval_count: 30,
        eval_count: 5,
      }),
    );
    const trace = vi.fn();

    await createRunner(fetchStub).generateObject({ ...REQUEST, trace });

    expect(trace).toHaveBeenCalledWith({
      model: "qwen2.5:3b",
      answer: '{"greeting":"hi"}',
      total_ms: 2500,
      load_ms: 400,
      prompt_tokens: 30,
      answer_tokens: 5,
    });
  });

  it("reports both answers when the first is malformed", async () => {
    const fetchStub = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(chatReply("not json"))
      .mockResolvedValueOnce(chatReply('{"greeting":"hello"}'));
    const trace = vi.fn();

    await createRunner(fetchStub).generateObject({ ...REQUEST, trace });

    expect(trace.mock.calls.map(([call]) => call.answer)).toEqual([
      "not json",
      '{"greeting":"hello"}',
    ]);
    expect(trace.mock.calls[0]?.[0]).toMatchObject({ prompt_tokens: 0, answer_tokens: 0 });
  });

  it("sends the schema as the answer format and returns the parsed answer", async () => {
    const fetchStub = vi.fn<typeof fetch>().mockResolvedValue(chatReply('{"greeting":"hi"}'));

    await expect(createRunner(fetchStub).generateObject(REQUEST)).resolves.toEqual({
      greeting: "hi",
    });

    expect(fetchStub.mock.calls[0]?.[0]).toBe("http://ollama.test/api/chat");
    expect(requestBody(fetchStub)).toMatchObject({
      model: "qwen2.5:3b",
      stream: false,
      messages: [
        { role: "system", content: "Be brief." },
        { role: "user", content: "Greet me." },
      ],
      format: { type: "object", required: ["greeting"] },
      options: { temperature: 0, seed: 0 },
    });
  });

  it("turns thinking off and limits the answer's length when asked to", async () => {
    const fetchStub = vi.fn<typeof fetch>().mockResolvedValue(chatReply('{"greeting":"hi"}'));

    await createRunner(fetchStub).generateObject({ ...REQUEST, maxTokens: 50 });

    expect(requestBody(fetchStub)).toMatchObject({ think: false, options: { num_predict: 50 } });
  });

  it("asks differently after an answer that was cut off", async () => {
    const fetchStub = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        Response.json({ message: { content: '{"greeting":"hi"}' }, done_reason: "length" }),
      )
      .mockResolvedValueOnce(chatReply('{"greeting":"hello"}'));

    await expect(createRunner(fetchStub).generateObject(REQUEST)).resolves.toEqual({
      greeting: "hello",
    });
    expect(requestBody(fetchStub, 1)).toMatchObject({
      options: { temperature: 0.3, seed: 1, repeat_penalty: 1.15 },
    });
  });

  it("asks again once when the answer does not match the schema", async () => {
    const fetchStub = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(chatReply('{"greeting":3}'))
      .mockResolvedValueOnce(chatReply('{"greeting":"hello"}'));

    await expect(createRunner(fetchStub).generateObject(REQUEST)).resolves.toEqual({
      greeting: "hello",
    });
    expect(fetchStub).toHaveBeenCalledTimes(2);
  });

  it("gives up after the second answer that is not JSON", async () => {
    const fetchStub = vi.fn<typeof fetch>().mockImplementation(async () => chatReply("Hi there!"));

    await expect(createRunner(fetchStub).generateObject(REQUEST)).rejects.toMatchObject({
      reason: "invalid_output",
    });
    expect(fetchStub).toHaveBeenCalledTimes(2);
  });

  it("reports an unreachable Ollama without retrying", async () => {
    const fetchStub = vi.fn<typeof fetch>().mockRejectedValue(new TypeError("fetch failed"));

    await expect(createRunner(fetchStub).generateObject(REQUEST)).rejects.toMatchObject({
      reason: "unavailable",
    });
    expect(fetchStub).toHaveBeenCalledTimes(1);
  });

  it("reports an error status from Ollama", async () => {
    const fetchStub = vi
      .fn<typeof fetch>()
      .mockResolvedValue(new Response("model not found", { status: 404 }));

    await expect(createRunner(fetchStub).generateObject(REQUEST)).rejects.toMatchObject({
      reason: "unavailable",
      message: "Ollama answered 404: model not found",
    });
  });

  it("times out a request that takes too long", async () => {
    const runner = createRunner(hangingFetch, { timeoutMs: 10 });

    await expect(runner.generateObject(REQUEST)).rejects.toMatchObject({ reason: "timeout" });
  });

  it("rejects with the caller's reason when the caller aborts", async () => {
    const controller = new AbortController();
    const answer = createRunner(hangingFetch).generateObject({
      ...REQUEST,
      signal: controller.signal,
    });
    controller.abort(new Error("closed"));

    await expect(answer).rejects.toThrow("closed");
  });

  it("runs no more requests at once than allowed", async () => {
    let running = 0;
    let most = 0;
    const fetchStub = vi.fn<typeof fetch>().mockImplementation(async () => {
      most = Math.max(most, ++running);
      await new Promise((resolve) => setTimeout(resolve, 5));
      running--;
      return chatReply('{"greeting":"hi"}');
    });
    const runner = createRunner(fetchStub, { maxConcurrency: 2 });

    await Promise.all([1, 2, 3, 4, 5].map(() => runner.generateObject(REQUEST)));

    expect(fetchStub).toHaveBeenCalledTimes(5);
    expect(most).toBe(2);
  });
});

describe("createOllamaRunner status", () => {
  it("is available when the model is downloaded", async () => {
    const fetchStub = vi.fn<typeof fetch>().mockResolvedValue(tagsReply("qwen2.5:3b"));

    await expect(createRunner(fetchStub).status()).resolves.toEqual({
      available: true,
      engine: "ollama",
      model: "qwen2.5:3b",
    });
  });

  it("matches an untagged model against its :latest entry", async () => {
    const fetchStub = vi.fn<typeof fetch>().mockResolvedValue(tagsReply("llama3:latest"));

    await expect(createRunner(fetchStub, { model: "llama3" }).status()).resolves.toMatchObject({
      available: true,
    });
  });

  it("says how to download a missing model", async () => {
    const fetchStub = vi.fn<typeof fetch>().mockResolvedValue(tagsReply("llama3:latest"));

    await expect(createRunner(fetchStub).status()).resolves.toMatchObject({
      available: false,
      reason: "The model is not downloaded. Run: ollama pull qwen2.5:3b",
    });
  });

  it("is unavailable when Ollama is not running", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const fetchStub = vi.fn<typeof fetch>().mockRejectedValue(new TypeError("fetch failed"));

    await expect(createRunner(fetchStub).status()).resolves.toMatchObject({
      available: false,
      reason: "Ollama is not reachable from the server.",
    });
  });
});

describe("createOllamaRunner loadedModels", () => {
  it("lists what Ollama has loaded", async () => {
    const fetchStub = vi.fn<typeof fetch>().mockResolvedValue(
      Response.json({
        models: [
          {
            name: "gemma4:latest",
            size: 9_000,
            size_vram: 8_000,
            expires_at: "2027-01-01T00:00:00Z",
          },
          { name: "other", size: 10 },
        ],
      }),
    );

    await expect(createRunner(fetchStub).loadedModels()).resolves.toEqual([
      {
        name: "gemma4:latest",
        size_bytes: 9_000,
        vram_bytes: 8_000,
        expires_at: "2027-01-01T00:00:00Z",
      },
      { name: "other", size_bytes: 10, vram_bytes: 0 },
    ]);
    expect(fetchStub.mock.calls[0]?.[0]).toBe("http://ollama.test/api/ps");
  });

  it("answers an empty list when Ollama cannot be reached or answers oddly", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const down = vi.fn<typeof fetch>().mockRejectedValue(new TypeError("fetch failed"));
    const odd = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ nope: true }));

    await expect(createRunner(down).loadedModels()).resolves.toEqual([]);
    await expect(createRunner(odd).loadedModels()).resolves.toEqual([]);
  });

  it("is empty when AI is off", async () => {
    await expect(createDisabledRunner().loadedModels()).resolves.toEqual([]);
  });
});

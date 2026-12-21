import { AiRunnerError } from "@recipe-book/ai";
import {
  fakeRunner,
  FAKE_ANSWER_TOKENS,
  FAKE_PROMPT_TOKENS,
  organizeEveryItem,
} from "@recipe-book/ai/testing";
import type { ClaimedRequest } from "@recipe-book/shared";
import { describe, expect, it } from "vitest";
import { runClaimedRequest } from "../runRequest.ts";

const NOW = 1_800_000_000_000;
const clock = () => {
  let at = NOW;
  return () => at++;
};

const organize = (items = 1): ClaimedRequest => ({
  id: "r1",
  job_id: "j1",
  kind: "organize_ingredients",
  model: "fake",
  payload: {
    items: Array.from({ length: items }, (_, i) => ({
      id: `i${i}`,
      name: `Cheddar Cheese ${i}`,
      candidates: [{ id: "c", name: "Cheese" }],
    })),
  },
  attempts: 1,
});

const interpret = (extra: object = {}): ClaimedRequest => ({
  id: "r2",
  job_id: "j1",
  kind: "interpret_instructions",
  model: "fake",
  payload: {
    ingredients: [{ id: "egg", name: "Egg" }],
    equipment: [],
    blocks: [{ id: "one", text: "Beat the egg." }],
    ...extra,
  },
  attempts: 1,
});

const signal = () => new AbortController().signal;

describe("runClaimedRequest", () => {
  it("runs an organize request with the model and answers with its suggestions and the prompt it took", async () => {
    const { runner, prompts } = fakeRunner(organizeEveryItem);

    const result = await runClaimedRequest(organize(), runner, signal(), clock());

    expect(result.answer).toEqual({
      suggestions: [{ item_id: "i0", decision: "existing", parent_id: "c" }],
      skipped: [],
    });
    expect(result.error_reason).toBeUndefined();
    expect(prompts).toHaveLength(1);
    expect(result.steps).toEqual([
      {
        model: "fake",
        system: expect.stringContaining("ingredient list into a hierarchy"),
        prompt: prompts[0],
        answer: expect.stringContaining("existing"),
        total_ms: 1500,
        load_ms: 200,
        prompt_tokens: FAKE_PROMPT_TOKENS,
        answer_tokens: FAKE_ANSWER_TOKENS,
        started_at: NOW,
        finished_at: NOW + 1,
      },
    ]);
  });

  it("records a step for every prompt of a request that takes several", async () => {
    const { runner, prompts } = fakeRunner(organizeEveryItem);

    const result = await runClaimedRequest(organize(12), runner, signal(), clock());

    expect(prompts).toHaveLength(2);
    expect(result.steps.map((step) => step.prompt)).toEqual(prompts);
  });

  it("runs an interpret request", async () => {
    const { runner } = fakeRunner(() => ({
      blocks: [{ block: 1, steps: [{ action: "Beat", text: "Beat the egg.", ingredients: [1] }] }],
    }));

    const result = await runClaimedRequest(interpret(), runner, signal(), clock());

    expect(result.answer).toMatchObject({
      blocks: [{ id: "one", steps: [{ instruction: "Beat", ingredient_ids: ["egg"] }] }],
    });
    expect(result.steps).toHaveLength(1);
  });

  it("runs an interpret request that asks for containers as the server did", async () => {
    const { runner, prompts } = fakeRunner(() => ({ containers: [], blocks: [] }));

    const result = await runClaimedRequest(
      interpret({ containers: [{ id: "bowl", name: "Bowl" }], containers_only: true }),
      runner,
      signal(),
      clock(),
    );

    expect(result.answer).toMatchObject({ blocks: [], containers: [] });
    expect(prompts[0]).toContain("Container types");
  });

  it("answers with the reason when the model fails, keeping the steps taken", async () => {
    const { runner } = fakeRunner(() => {
      throw new AiRunnerError("unavailable", "Ollama is not reachable from the server.");
    });

    const result = await runClaimedRequest(organize(), runner, signal(), clock());

    expect(result).toMatchObject({
      error_reason: "unavailable",
      error: "Ollama is not reachable from the server.",
    });
    expect(result.answer).toBeUndefined();
    expect(result.steps).toMatchObject([{ error_reason: "unavailable", prompt_tokens: 0 }]);
  });

  it("skips what the model cannot answer rather than failing the request", async () => {
    const { runner } = fakeRunner(() => {
      throw new AiRunnerError("invalid_output", "not JSON");
    });

    const result = await runClaimedRequest(organize(), runner, signal(), clock());

    expect(result.answer).toEqual({ suggestions: [], skipped: ["i0"] });
    expect(result.steps[0]).toMatchObject({ error_reason: "invalid_output" });
  });

  it("calls an unexpected failure unavailable, with what it said", async () => {
    const { runner } = fakeRunner(() => {
      throw new Error("disk on fire");
    });

    const result = await runClaimedRequest(organize(), runner, signal(), clock());

    expect(result).toMatchObject({ error_reason: "unavailable", error: "disk on fire" });
    expect(result.steps[0]).toMatchObject({ error_reason: "error" });
  });

  it("refuses a payload it cannot read, without asking the model", async () => {
    const { runner, prompts } = fakeRunner(organizeEveryItem);

    const result = await runClaimedRequest(
      { ...organize(), payload: { items: "all of them" } },
      runner,
      signal(),
      clock(),
    );

    expect(result.error_reason).toBe("invalid_output");
    expect(result.error).toContain("could not read the request");
    expect(result.steps).toEqual([]);
    expect(prompts).toEqual([]);
  });

  it("rejects, rather than answering, when it is told to stop", async () => {
    const stop = new AbortController();
    const { runner } = fakeRunner(async () => {
      stop.abort(new Error("cancelled"));
      return { answers: [] };
    });

    await expect(runClaimedRequest(organize(), runner, stop.signal, clock())).rejects.toThrow(
      "cancelled",
    );
  });
});

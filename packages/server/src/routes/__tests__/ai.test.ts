import type { AnyCompanion, OrganizeItem } from "@recipe-book/shared";
import express from "express";
import request from "supertest";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  AiRunnerError,
  createDisabledRunner,
  type AiRunner,
  type GenerateObjectRequest,
} from "../../ai/aiRunner.ts";
import { createAiRouter } from "../ai.ts";

function createTestApp(runner: AiRunner) {
  const app = express();
  app.use(express.json());
  app.use("/ai", createAiRouter(runner));
  return app;
}

/** A runner whose model answers with `reply`, checked against the schema like the real one. */
function fakeRunner(reply: (prompt: string) => unknown) {
  const prompts: string[] = [];
  const runner: AiRunner = {
    status: async () => ({ available: true, engine: "ollama", model: "fake" }),
    generateObject: async <C extends AnyCompanion>({
      schema,
      prompt,
    }: GenerateObjectRequest<C>) => {
      prompts.push(prompt);
      return schema.type.assert(reply(prompt));
    },
  };
  return { runner, prompts };
}

const item = (id: string, name: string, ...candidates: [string, string][]): OrganizeItem => ({
  id,
  name,
  candidates: candidates.map(([cid, cname]) => ({ id: cid, name: cname })),
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("GET /ai/status", () => {
  it("returns the runner's status", async () => {
    const response = await request(createTestApp(fakeRunner(() => ({})).runner)).get("/ai/status");

    expect(response.status).toBe(200);
    expect(response.body).toEqual({ available: true, engine: "ollama", model: "fake" });
  });
});

describe("POST /ai/organize-ingredients", () => {
  it("suggests a merge for a candidate that is the same ingredient", async () => {
    const { runner } = fakeRunner(() => ({
      answers: [
        { item: 1, decision: "same", candidate: 1 },
        // Not made of the item's words, so not the same thing
        { item: 2, decision: "same", candidate: 1 },
      ],
    }));

    const response = await request(createTestApp(runner))
      .post("/ai/organize-ingredients")
      .send({
        items: [
          item("a", "Parsley sprigs for the top", ["p", "Parsley"]),
          item("b", "Brown Sugar", ["w", "White Sugar"]),
        ],
      });

    expect(response.body.suggestions).toEqual([
      { item_id: "a", decision: "merge", target_id: "p" },
    ]);
  });

  const items = [
    item("a", "Cheddar Cheese", ["c", "Cheese"]),
    item("b", "Red Onion", ["g", "Green Onion"]),
  ];

  it("turns the model's numbered answers into suggestions", async () => {
    const { runner, prompts } = fakeRunner(() => ({
      answers: [
        { item: 1, decision: "existing", candidate: 1 },
        { item: 2, decision: "new_parent", parent_name: "Onion", siblings: [1, 1] },
      ],
    }));

    const response = await request(createTestApp(runner))
      .post("/ai/organize-ingredients")
      .send({ items });

    expect(response.status).toBe(200);
    expect(response.body.suggestions).toEqual([
      { item_id: "a", decision: "existing", parent_id: "c" },
      { item_id: "b", decision: "new_parent", parent_name: "Onion", sibling_ids: ["g"] },
    ]);
    expect(prompts[0]).toContain('Item 1: "Cheddar Cheese", candidates 1 "Cheese"');
  });

  it("drops answers about things that were not offered", async () => {
    const { runner } = fakeRunner(() => ({
      answers: [
        { item: 9, decision: "existing", candidate: 1 },
        { item: 1, decision: "existing", candidate: 5 },
        { item: 2, decision: "new_parent", parent_name: " ", siblings: [1] },
      ],
    }));

    const response = await request(createTestApp(runner))
      .post("/ai/organize-ingredients")
      .send({ items });

    expect(response.body).toEqual({ suggestions: [] });
  });

  it("does not take a sibling for a parent", async () => {
    const { runner } = fakeRunner(() => ({
      answers: [
        { item: 1, decision: "existing", candidate: 1 },
        { item: 2, decision: "existing", candidate: 2 },
      ],
    }));
    const sugars = [
      item("w", "White Sugar", ["b", "Packed Brown Sugar"]),
      item("b", "Packed Brown Sugar", ["w", "White Sugar"], ["s", "Sugar"]),
    ];

    const response = await request(createTestApp(runner))
      .post("/ai/organize-ingredients")
      .send({ items: sugars });

    // The first answer names a sibling; the second picks the broader "Sugar"
    expect(response.body.suggestions).toEqual([
      { item_id: "b", decision: "existing", parent_id: "s" },
    ]);
  });

  it("asks about a long list in several prompts", async () => {
    const { runner, prompts } = fakeRunner(() => ({ answers: [] }));
    const many = Array.from({ length: 25 }, (_, i) => item(`i${i}`, `Salt ${i}`, ["s", "Salt"]));

    await request(createTestApp(runner)).post("/ai/organize-ingredients").send({ items: many });

    expect(prompts).toHaveLength(3);
  });

  it("keeps the other batches when one answer is garbled", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    let call = 0;
    const { runner } = fakeRunner(() => {
      if (call++ === 0) throw new AiRunnerError("invalid_output", "nonsense");
      return { answers: [{ item: 1, decision: "existing", candidate: 1 }] };
    });
    const many = Array.from({ length: 11 }, (_, i) => item(`i${i}`, `Salt ${i}`, ["s", "Salt"]));

    const response = await request(createTestApp(runner))
      .post("/ai/organize-ingredients")
      .send({ items: many });

    expect(response.body.suggestions).toEqual([
      { item_id: "i10", decision: "existing", parent_id: "s" },
    ]);
  });

  it("answers 503 with the reason when the model cannot be reached", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});

    const response = await request(createTestApp(createDisabledRunner()))
      .post("/ai/organize-ingredients")
      .send({ items });

    expect(response.status).toBe(503);
    expect(response.body).toEqual({
      error: "Server AI is turned off (AI_ENGINE=none).",
      reason: "unavailable",
    });
  });

  it("rejects more ingredients than one request may carry", async () => {
    const many = Array.from({ length: 26 }, (_, i) => item(`i${i}`, `Salt ${i}`));

    const response = await request(createTestApp(createDisabledRunner()))
      .post("/ai/organize-ingredients")
      .send({ items: many });

    expect(response.status).toBe(400);
  });
});

describe("POST /ai/interpret-instructions", () => {
  const body = {
    ingredients: [
      { id: "flour", name: "Flour" },
      { id: "egg", name: "Egg" },
    ],
    equipment: [{ id: "oven", name: "Oven" }],
    blocks: [
      { id: "one", text: "Beat the egg. Bake for 20-25 minutes." },
      { id: "two", text: "Lovely with tea." },
    ],
  };

  it("turns the model's numbered answers into steps, one block per prompt", async () => {
    const { runner, prompts } = fakeRunner((prompt) => ({
      blocks: prompt.includes("Lovely")
        ? [{ block: 1, steps: [] }]
        : [
            {
              block: 1,
              steps: [
                // The text names no oven, so the equipment is dropped
                { action: "Beat", text: "Beat the egg.", ingredients: [2, 7], equipment: 1 },
                { action: "Bake", text: "Bake for 20-25 minutes.", equipment: 1 },
                { action: " ", text: "" },
              ],
            },
            { block: 9, steps: [{ action: "Invent", text: "x" }] },
          ],
    }));

    const response = await request(createTestApp(runner))
      .post("/ai/interpret-instructions")
      .send(body);

    expect(response.body).toEqual({
      blocks: [
        {
          id: "one",
          steps: [
            { instruction: "Beat", description: "Beat the egg.", ingredient_ids: ["egg"] },
            {
              instruction: "Bake",
              description: "Bake for 20-25 minutes.",
              ingredient_ids: [],
              equipment_id: "oven",
              duration_seconds: 1500,
            },
          ],
        },
      ],
    });
    expect(prompts).toHaveLength(2);
    expect(prompts[0]).toContain('Ingredients: 1 "Flour", 2 "Egg"');
    expect(prompts[1]).toContain('Block 1: "Lovely with tea."');
  });

  it("rejects a body without blocks", async () => {
    const response = await request(createTestApp(createDisabledRunner()))
      .post("/ai/interpret-instructions")
      .send({ ingredients: [], equipment: [] });

    expect(response.status).toBe(400);
  });
});

import type { OrganizeItem } from "@recipe-book/shared";
import { getRequestListener } from "@hono/node-server";
import { Hono } from "hono";
import request from "supertest";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AiRunnerError, createDisabledRunner, type AiRunner } from "../../ai/aiRunner.ts";
import { fakeRunner } from "../../testing/fakeAiRunner.ts";
import { NODE_ADAPTER_OPTIONS } from "../../http/createHttpApp.ts";
import { createAiRoutes } from "../ai.ts";

function createTestApp(runner: AiRunner) {
  const app = new Hono();
  app.route("/ai", createAiRoutes(runner));
  return getRequestListener(app.fetch, NODE_ADAPTER_OPTIONS);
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

    expect(response.body).toEqual({ suggestions: [], skipped: [] });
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

  it.each(["timeout", "invalid_output"] as const)(
    "asks one at a time after a %s, and skips only the ingredient at fault",
    async (reason) => {
      vi.spyOn(console, "warn").mockImplementation(() => {});
      const { runner, prompts } = fakeRunner((prompt) => {
        if (prompt.includes('"Salt 3"')) throw new AiRunnerError(reason, "stuck");
        return { answers: [{ item: 1, decision: "existing", candidate: 1 }] };
      });
      const many = Array.from({ length: 11 }, (_, i) => item(`i${i}`, `Salt ${i}`, ["s", "Salt"]));

      const response = await request(createTestApp(runner))
        .post("/ai/organize-ingredients")
        .send({ items: many });

      expect(response.status).toBe(200);
      expect(response.body.skipped).toEqual(["i3"]);
      // The nine others of the failed prompt, and the one in the next
      expect(response.body.suggestions).toHaveLength(10);
      expect(prompts).toHaveLength(12);
    },
  );

  it("does not carry on when the model cannot be reached", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const { runner, prompts } = fakeRunner(() => {
      throw new AiRunnerError("unavailable", "gone");
    });
    const many = Array.from({ length: 11 }, (_, i) => item(`i${i}`, `Salt ${i}`, ["s", "Salt"]));

    const response = await request(createTestApp(runner))
      .post("/ai/organize-ingredients")
      .send({ items: many });

    expect(response.status).toBe(503);
    expect(prompts).toHaveLength(1);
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
      skipped: [],
    });
    expect(prompts).toHaveLength(2);
    expect(prompts[0]).toContain('Ingredients: 1 "Flour", 2 "Egg"');
    expect(prompts[1]).toContain('Block 1: "Lovely with tea."');
  });

  it("skips only the block that times out", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const { runner } = fakeRunner((prompt) => {
      if (prompt.includes("Beat")) throw new AiRunnerError("timeout", "stuck");
      return { blocks: [{ block: 1, steps: [{ action: "Serve", text: "Lovely with tea." }] }] };
    });

    const response = await request(createTestApp(runner))
      .post("/ai/interpret-instructions")
      .send(body);

    expect(response.body.skipped).toEqual(["one"]);
    expect(response.body.blocks).toMatchObject([{ id: "two" }]);
  });

  it("rejects a body without blocks", async () => {
    const response = await request(createTestApp(createDisabledRunner()))
      .post("/ai/interpret-instructions")
      .send({ ingredients: [], equipment: [] });

    expect(response.status).toBe(400);
  });
});

describe("POST /ai/interpret-instructions with containers", () => {
  const body = {
    ingredients: [
      { id: "butter", name: "Butter" },
      { id: "sugar", name: "Sugar" },
      { id: "flour", name: "Flour" },
      { id: "salt", name: "Salt" },
    ],
    equipment: [{ id: "oven", name: "Oven" }],
    containers: [
      { id: "bowl", name: "Bowl" },
      { id: "pot", name: "Pot" },
    ],
    blocks: [
      { id: "one", text: "Cream butter and sugar. Combine flour and salt." },
      { id: "two", text: "Add flour mixture." },
    ],
  };
  const CREAMED = { type: 1, name: "creamed butter", ingredients: [1, 2] };
  const DRY = { type: 1, name: "dry ingredients", ingredients: [3, 4, 4, 9] };
  const CONTAINERS = [
    { container_id: "bowl", descriptor: "creamed butter", ingredient_ids: ["butter", "sugar"] },
    { container_id: "bowl", descriptor: "dry ingredients", ingredient_ids: ["flour", "salt"] },
  ];
  const FIRST = {
    block: 1,
    steps: [
      { action: "Cream", text: "Cream butter and sugar.", ingredients: [1, 2] },
      { action: "Combine", text: "Combine flour and salt.", ingredients: [3, 4] },
    ],
  };
  const send = (runner: AiRunner, extra: object = {}) =>
    request(createTestApp(runner))
      .post("/ai/interpret-instructions")
      .send({ ...body, ...extra });

  it("reads the whole recipe in one prompt, and steps on a mixture get all that is in it", async () => {
    const { runner, prompts } = fakeRunner(() => ({
      containers: [CREAMED, DRY],
      method: [
        FIRST,
        { block: 2, steps: [{ action: "Add", text: "Add flour mixture.", ingredients: [3] }] },
      ],
    }));

    const response = await send(runner);

    expect(prompts).toHaveLength(1);
    expect(prompts[0]).toContain('Container types: 1 "Bowl", 2 "Pot"');
    expect(response.body.containers).toEqual(CONTAINERS);
    expect(response.body).not.toHaveProperty("containers_skipped");
    expect(response.body.blocks).toMatchObject([
      { id: "one" },
      { id: "two", steps: [{ instruction: "Add", ingredient_ids: ["flour", "salt"] }] },
    ]);
  });

  it("keeps the numbers steps use when a container before theirs is left out", async () => {
    const { runner } = fakeRunner(() => ({
      containers: [
        { type: 1, name: "lone salt", ingredients: [4] },
        { type: 7, name: "no such type", ingredients: [1, 2] },
        { type: 2, name: "Pot contents", ingredients: [1, 2] },
      ],
      method: [FIRST, { block: 2, steps: [{ action: "Heat", text: "Add", containers: [3, 1] }] }],
    }));

    const response = await send(runner);

    // A name that only repeats the type says nothing
    expect(response.body.containers).toEqual([
      { container_id: "pot", descriptor: "", ingredient_ids: ["butter", "sugar"] },
    ]);
    expect(response.body.blocks[1].steps[0].ingredient_ids).toEqual(["butter", "sugar"]);
  });

  it("asks again about only the blocks it was given no steps for", async () => {
    const { runner, prompts } = fakeRunner((prompt) =>
      prompt.includes("Container types")
        ? { containers: [CREAMED, DRY], method: [FIRST, { block: 2, steps: [] }] }
        : { blocks: [{ block: 1, steps: [{ action: "Add", text: "Add flour mixture." }] }] },
    );

    const response = await send(runner);

    expect(prompts).toHaveLength(2);
    expect(prompts[1]).not.toContain("Cream butter");
    expect(response.body.blocks).toMatchObject([
      { id: "one" },
      { id: "two", steps: [{ ingredient_ids: ["flour", "salt"] }] },
    ]);
  });

  it("asks about the containers and each block by themselves when that prompt fails", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const { runner, prompts } = fakeRunner((prompt) => {
      if (prompt.includes("Method:")) return { containers: [DRY] };
      if (prompt.includes("Container types")) throw new AiRunnerError("timeout", "stuck");
      return { blocks: [{ block: 1, steps: [{ action: "Add", text: "Add flour mixture." }] }] };
    });

    const response = await send(runner);

    expect(prompts).toHaveLength(4);
    expect(response.body.containers).toEqual([CONTAINERS[1]]);
    expect(response.body.blocks).toHaveLength(2);
    expect(response.body.skipped).toEqual([]);
  });

  it("says the containers were skipped when the model cannot answer about them", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const { runner } = fakeRunner((prompt) => {
      if (prompt.includes("Container types")) throw new AiRunnerError("invalid_output", "stuck");
      return { blocks: [FIRST] };
    });

    const response = await send(runner);

    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({ containers: [], containers_skipped: true, skipped: [] });
    expect(response.body.blocks).toHaveLength(2);
  });

  it("does not carry on when the model cannot be reached", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const { runner, prompts } = fakeRunner(() => {
      throw new AiRunnerError("unavailable", "gone");
    });

    const response = await send(runner);

    expect(response.status).toBe(503);
    expect(prompts).toHaveLength(1);
  });

  it("only infers containers when told to", async () => {
    const { runner, prompts } = fakeRunner(() => ({ containers: [CREAMED, DRY] }));

    const response = await send(runner, { containers_only: true });

    expect(prompts).toHaveLength(1);
    expect(prompts[0]).not.toContain("Equipment");
    expect(response.body).toEqual({ blocks: [], containers: CONTAINERS });
  });

  it("says so when containers alone cannot be inferred", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const { runner } = fakeRunner(() => {
      throw new AiRunnerError("timeout", "stuck");
    });

    const response = await send(runner, { containers_only: true });

    expect(response.body).toEqual({ blocks: [], containers: [], containers_skipped: true });
  });
});

import express from "express";
import request from "supertest";
import { describe, expect, it } from "vitest";
import { createDisabledRunner, type AiRunner } from "../../ai/aiRunner.ts";
import { createAiRouter } from "../ai.ts";

function createTestApp(runner: AiRunner) {
  const app = express();
  app.use(express.json());
  app.use("/ai", createAiRouter(runner));
  return app;
}

describe("GET /ai/status", () => {
  it("returns the runner's status", async () => {
    const runner: AiRunner = {
      ...createDisabledRunner(),
      status: async () => ({ available: true, engine: "ollama", model: "qwen2.5:3b" }),
    };

    const response = await request(createTestApp(runner)).get("/ai/status");

    expect(response.status).toBe(200);
    expect(response.body).toEqual({ available: true, engine: "ollama", model: "qwen2.5:3b" });
  });
});

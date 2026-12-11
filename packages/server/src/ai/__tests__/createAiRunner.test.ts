import { Companion } from "@recipe-book/shared";
import { type } from "arktype";
import { describe, expect, it } from "vitest";
import { parseServerConfig } from "../../config.ts";
import { createAiRunner } from "../createAiRunner.ts";

const Anything = Companion("Anything", type({}));

describe("createAiRunner", () => {
  it("answers nothing when AI is turned off", async () => {
    const runner = createAiRunner(parseServerConfig({ AI_ENGINE: "none" }));

    await expect(runner.status()).resolves.toEqual({
      available: false,
      engine: "none",
      reason: "Server AI is turned off (AI_ENGINE=none).",
    });
    await expect(
      runner.generateObject({ system: "", prompt: "", schema: Anything }),
    ).rejects.toMatchObject({ reason: "unavailable" });
  });
});

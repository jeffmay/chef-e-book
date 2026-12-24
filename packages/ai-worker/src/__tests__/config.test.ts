import { describe, expect, it } from "vitest";
import { parseWorkerConfig } from "../config.ts";

const GOOD = {
  WORKER_SERVER_URL: "https://sync.example.com",
  WORKER_SECRET: "aiw_abc123",
  WORKER_MODELS: "gemma4",
} as const;

describe("parseWorkerConfig", () => {
  it("fills in the defaults", () => {
    expect(parseWorkerConfig(GOOD)).toEqual({
      ...GOOD,
      WORKER_MODELS: ["gemma4"],
      OLLAMA_URL: "http://localhost:11434",
      WORKER_MAX_CONCURRENCY: 1,
      AI_TIMEOUT_MS: 120_000,
      WORKER_HEARTBEAT_MS: 5000,
      WORKER_CLAIM_WAIT_MS: 20_000,
      WORKER_NUDGE_HOST: "127.0.0.1",
      WORKER_IDLE_CHECK_MS: 3_600_000,
    });
  });

  it("reads a list of models, without blanks or repeats", () => {
    expect(
      parseWorkerConfig({ ...GOOD, WORKER_MODELS: " gemma4, llama3 ,,gemma4" }).WORKER_MODELS,
    ).toEqual(["gemma4", "llama3"]);
  });

  it("reads numbers from the text an environment holds", () => {
    expect(
      parseWorkerConfig({ ...GOOD, WORKER_MAX_CONCURRENCY: "3", WORKER_CLAIM_WAIT_MS: "25000" }),
    ).toMatchObject({ WORKER_MAX_CONCURRENCY: 3, WORKER_CLAIM_WAIT_MS: 25_000 });
  });

  it.each([
    [{ WORKER_SERVER_URL: undefined }, "WORKER_SERVER_URL"],
    [{ WORKER_SERVER_URL: "sync" }, "WORKER_SERVER_URL"],
    [{ WORKER_SECRET: undefined }, "WORKER_SECRET"],
    [{ WORKER_SECRET: "not-a-worker-secret" }, "WORKER_SECRET"],
    [{ WORKER_MODELS: undefined }, "WORKER_MODELS"],
    [{ WORKER_MODELS: " , " }, "WORKER_MODELS"],
    [{ WORKER_MAX_CONCURRENCY: "0" }, "WORKER_MAX_CONCURRENCY"],
    [{ WORKER_CLAIM_WAIT_MS: "26000" }, "WORKER_CLAIM_WAIT_MS"],
    [{ WORKER_CLAIM_WAIT_MS: "10" }, "WORKER_CLAIM_WAIT_MS"],
  ])("refuses %j, naming the setting", (change, name) => {
    expect(() => parseWorkerConfig({ ...GOOD, ...change })).toThrow(name);
  });

  it("does not repeat the secret in what it says is wrong", () => {
    expect(() => parseWorkerConfig({ ...GOOD, WORKER_SECRET: "hunter2" })).not.toThrow(/hunter2/);
  });
});

describe("the nudge settings", () => {
  const env = {
    WORKER_SERVER_URL: "https://sync.example.com",
    WORKER_SECRET: "aiw_x",
    WORKER_MODELS: "gemma4",
  };

  it("are off unless a port is named, and listen on this machine only", () => {
    expect(parseWorkerConfig(env)).toMatchObject({
      WORKER_NUDGE_HOST: "127.0.0.1",
      WORKER_IDLE_CHECK_MS: 3_600_000,
    });
    expect(parseWorkerConfig(env).WORKER_NUDGE_PORT).toBeUndefined();
    expect(parseWorkerConfig({ ...env, WORKER_NUDGE_PORT: "8787" }).WORKER_NUDGE_PORT).toBe(8787);
    expect(() => parseWorkerConfig({ ...env, WORKER_NUDGE_PORT: "0" })).toThrow(
      "WORKER_NUDGE_PORT",
    );
  });
});

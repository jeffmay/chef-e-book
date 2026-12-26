import { afterEach, describe, expect, it, vi } from "vitest";
import { openApiAppFromEnv, runSweepFromEnv } from "../apiEnv.ts";

vi.mock("@netlify/blobs", async () => {
  const { FakeBlobs } = await import("../../testing/fakeBlobs.ts");
  return { getStore: () => new FakeBlobs() };
});

const GOOD = {
  STORAGE_ENGINE: "netlify-blobs",
  NETLIFY_PROJECT_ID: "site-123",
  DATABASE_URL: "postgres://user@db.example.com/chefe",
  PUBLIC_URL: "https://sync.example.com",
  CORS_ORIGINS: "https://app.example.com",
} as const;

describe("importing the functions' code", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  it("reads no settings, so a build that needs none cannot fail on one", async () => {
    vi.stubEnv("DATABASE_URL", "psql 'postgresql://user@db.example.com/chefe'");
    vi.resetModules();

    await expect(import("../apiEnv.ts")).resolves.toBeDefined();
    await expect(import("../../netlify/build.ts")).resolves.toBeDefined();
    await expect(import("../../storage/index.ts")).resolves.toBeDefined();
  });
});

describe("a function's settings", () => {
  it.each([
    [{ ...GOOD, STORAGE_ENGINE: "local-file" }, "STORAGE_ENGINE=netlify-blobs"],
    [{ ...GOOD, NETLIFY_PROJECT_ID: undefined }, "NETLIFY_PROJECT_ID"],
    [{ ...GOOD, DATABASE_URL: "pglite://./data/admin-db" }, "postgres:// URL"],
    [{ ...GOOD, DATABASE_URL: "memory://" }, "postgres:// URL"],
  ])("refuse a setup that would not work across instances: %#", async (env, message) => {
    await expect(openApiAppFromEnv(env)).rejects.toThrow(message);
    await expect(runSweepFromEnv(env)).rejects.toThrow(message);
  });

  it("refuse an invalid value with arktype's reason", async () => {
    await expect(openApiAppFromEnv({ ...GOOD, PUBLIC_URL: "nope" })).rejects.toThrow("PUBLIC_URL");
  });
});

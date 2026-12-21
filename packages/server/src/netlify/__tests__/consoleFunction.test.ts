import { afterEach, describe, expect, it, vi } from "vitest";
import { openConsoleAppFromEnv, NETLIFY_CLIENT_IP } from "../../api/consoleEnv.ts";
import * as consoleFunction from "../console-function/admin.ts";
import * as api from "../functions/api.ts";
import * as edge from "../edge-functions/sync.ts";

vi.mock("@netlify/blobs", async () => {
  const { FakeBlobs } = await import("../../testing/fakeBlobs.ts");
  // One store per name, as the real service has: a handle opened twice sees the same blobs
  const stores = new Map<string, InstanceType<typeof FakeBlobs>>();
  return {
    getStore: vi.fn((options: { name: string }) => {
      const store = stores.get(options.name) ?? new FakeBlobs();
      stores.set(options.name, store);
      return store;
    }),
  };
});

const GOOD = {
  STORAGE_ENGINE: "netlify-blobs",
  NETLIFY_PROJECT_ID: "site-123",
  DATABASE_URL: "postgres://user@db.example.com/chefe",
  PUBLIC_URL: "https://sync.example.com",
  CORS_ORIGINS: "https://app.example.com",
  ADMIN_PUBLIC_URL: "https://admin.example.com",
} as const;

afterEach(() => {
  vi.clearAllMocks();
});

describe("the console function's settings", () => {
  it("needs ADMIN_PUBLIC_URL, whose local default would refuse every change", async () => {
    const { ADMIN_PUBLIC_URL: _omitted, ...without } = GOOD;
    await expect(openConsoleAppFromEnv(without)).rejects.toThrow("ADMIN_PUBLIC_URL");
    await expect(openConsoleAppFromEnv({ ...GOOD, ADMIN_PUBLIC_URL: "" })).rejects.toThrow(
      "ADMIN_PUBLIC_URL",
    );
  });

  it.each([
    [{ ...GOOD, STORAGE_ENGINE: "local-file" }, "STORAGE_ENGINE=netlify-blobs"],
    [{ ...GOOD, DATABASE_URL: "pglite://./data/admin-db" }, "postgres:// URL"],
  ])("refuse what the API function refuses: %#", async (env, message) => {
    await expect(openConsoleAppFromEnv(env)).rejects.toThrow(message);
  });

  it("opens Blobs with the token when the console is a site of its own", async () => {
    const { getStore } = await import("@netlify/blobs");
    const app = await openConsoleAppFromEnv({ ...GOOD, NETLIFY_BLOBS_TOKEN: "secret-token" });
    // The secret box key is read at start, from the site that owns the data
    expect(getStore).toHaveBeenCalledWith(expect.objectContaining({ token: "secret-token" }));
    expect(app.fetch).toBeTypeOf("function");
  });

  it("opens Blobs from the platform's own context when there is no token", async () => {
    const { getStore } = await import("@netlify/blobs");
    await openConsoleAppFromEnv(GOOD);
    for (const [options] of vi.mocked(getStore).mock.calls) {
      expect(options).not.toHaveProperty("token");
    }
  });

  it("names the visitor from the header Netlify sets", () => {
    expect(NETLIFY_CLIENT_IP).toBe("x-nf-client-connection-ip");
  });
});

describe("the console function", () => {
  it("answers every path of its own site", () => {
    expect(consoleFunction.config).toEqual({ path: "/*" });
  });

  it("is in a folder of its own, so the API's deploy never holds it (or the other way round)", () => {
    // Folder membership is the routing: two functions claiming `/*` and `/auth/*` would collide
    expect(api.config.path).not.toContain("/*");
    expect(edge.config.path).not.toContain("/*");
  });
});

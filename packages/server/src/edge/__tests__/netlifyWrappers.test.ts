import { describe, expect, it, vi } from "vitest";
import { buildSyncApp } from "../buildSyncApp.ts";
import { handleEdge, PASSTHROUGH_HEADER } from "../passthrough.ts";

// Outside Netlify's runtime there is no Blobs context (site and token), so `getStore` would refuse
vi.mock("@netlify/blobs", async () => {
  const { FakeBlobs } = await import("../../testing/fakeBlobs.ts");
  return { getStore: () => new FakeBlobs() };
});

const SETTINGS = {
  NETLIFY_PROJECT_ID: "site-123",
  PUBLIC_URL: "https://sync.example.com",
  CORS_ORIGINS: "https://app.example.com",
} as const;

const envOf = (values: Readonly<Record<string, string>>) => ({
  get: (name: string): string | undefined => values[name],
});

describe("handleEdge", () => {
  const request = new Request("https://sync.example.com/users/me");

  it("answers with the app's response, never calling next", async () => {
    const next = vi.fn(async () => new Response("next"));
    const response = await handleEdge(
      { fetch: () => new Response("app", { status: 201 }) },
      request,
      { next },
    );
    expect(response.status).toBe(201);
    expect(next).not.toHaveBeenCalled();
  });

  it("hands a request the app marks for passing on to whatever comes next", async () => {
    const next = vi.fn(async () => new Response("the Node function"));
    const response = await handleEdge(
      { fetch: () => new Response(null, { status: 404, headers: { [PASSTHROUGH_HEADER]: "1" } }) },
      request,
      { next },
    );
    expect(await response.text()).toBe("the Node function");
    expect(next).toHaveBeenCalledOnce();
  });
});

describe("buildSyncApp", () => {
  it.each(Object.keys(SETTINGS))("says which setting is missing: %s", (name) => {
    const { [name as keyof typeof SETTINGS]: _removed, ...rest } = SETTINGS;
    expect(() => buildSyncApp(envOf(rest))).toThrow(`${name} is not set`);
  });

  it("refuses a PUBLIC_URL that is not a server address", () => {
    expect(() => buildSyncApp(envOf({ ...SETTINGS, PUBLIC_URL: "nope" }))).toThrow();
  });

  it("builds the app over Blobs without touching them until a request needs them", async () => {
    const { app } = buildSyncApp(envOf(SETTINGS));
    // No token is refused before any key or document is read
    expect((await app.request("/sync", { method: "POST" })).status).toBe(401);
    expect(
      (
        await app.request("/sync", {
          method: "OPTIONS",
          headers: { Origin: SETTINGS.CORS_ORIGINS },
        })
      ).status,
    ).toBe(204);
  });

  it("adds Server-Timing when SERVER_TIMING=1", async () => {
    const { app } = buildSyncApp(envOf({ ...SETTINGS, SERVER_TIMING: "1" }));
    expect((await app.request("/sync", { method: "POST" })).headers.get("Server-Timing")).toMatch(
      /^app;dur=/,
    );
  });
});

describe("the Netlify entry files", () => {
  it("serve /sync and /books on the edge, except the access list the Node function answers", async () => {
    vi.stubGlobal("Netlify", { env: envOf(SETTINGS) });
    const edge = await import("../../netlify/edge-functions/sync.ts");
    expect(edge.config).toEqual({
      path: ["/sync", "/books", "/books/*"],
      excludedPath: ["/books/*/access"],
    });

    const next = vi.fn(async () => new Response("next"));
    const refused = await edge.default(
      new Request("https://sync.example.com/sync", { method: "POST" }),
      { next },
    );
    expect(refused.status).toBe(401);
    const passed = await edge.default(new Request("https://sync.example.com/users/me"), { next });
    expect(await passed.text()).toBe("next");
    expect(next).toHaveBeenCalledOnce();
    vi.unstubAllGlobals();
  });

  it("run the same app as a Node function, which answers a hand-on with a plain 404", async () => {
    for (const [name, value] of Object.entries(SETTINGS)) vi.stubEnv(name, value);
    const fn = await import("../../netlify/fallback-functions/sync.ts");
    const edge = await import("../../netlify/edge-functions/sync.ts");
    expect(fn.config).toEqual(edge.config);

    expect(
      (await fn.default(new Request("https://sync.example.com/sync", { method: "POST" }))).status,
    ).toBe(401);
    const missing = await fn.default(new Request("https://sync.example.com/users/me"));
    expect(missing.status).toBe(404);
    expect(missing.headers.get(PASSTHROUGH_HEADER)).toBeNull();
    vi.unstubAllEnvs();
  });
});

import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import * as edge from "../edge-functions/sync.ts";
import * as fallback from "../fallback-functions/sync.ts";
import * as api from "../functions/api.ts";
import * as queueSweep from "../functions/queueSweep.ts";
import * as sweep from "../functions/sweep.ts";

vi.mock("../../api/apiEnv.ts", () => ({
  openApiAppFromEnv: vi.fn(async () => {
    throw new Error("A function needs DATABASE_URL to be a postgres:// URL");
  }),
  runSweepFromEnv: vi.fn(async () => ({
    finished: 2,
    cleared: 1,
    queue: { workers_down: 0, exhausted: 0, unserved: 0 },
    key_ids: ["k1"],
  })),
  runQueueSweepFromEnv: vi.fn(async () => ({ workers_down: 1, exhausted: 0, unserved: 2 })),
}));

/** Does a Netlify path pattern (`*` at the end or in the middle, `:name` for a segment) match? */
function matches(pattern: string, path: string): boolean {
  const source = pattern
    .split("/")
    .map((part) => (part.startsWith(":") ? "[^/]+" : part.replaceAll("*", ".*")))
    .join("/");
  return new RegExp(`^${source}$`).test(path);
}

function claimedBy(
  config: { path: readonly string[]; excludedPath?: readonly string[] },
  path: string,
): boolean {
  return (
    config.path.some((p) => matches(p, path)) &&
    !(config.excludedPath ?? []).some((p) => matches(p, path))
  );
}

const SERVED_PATHS = [
  "/sync",
  "/books",
  "/books/b1",
  "/books/b1/owners",
  "/books/b1/requests",
  "/books/b1/access",
  "/auth/login/options",
  "/oauth/token",
  "/oauth/logout",
  "/users/me",
  "/users/sync",
  "/users/device-requests",
  "/server-user",
  "/server-user/link",
  "/recipes/extract",
  "/ai/status",
  "/ai/jobs",
  "/.well-known/jwks.json",
  "/.well-known/oauth-authorization-server",
] as const;

/** The web app's pages, from its route list, with something in place of each parameter. */
const WEB_PAGES = [
  "/",
  ...[
    ...readFileSync(new URL("../../../../web/src/routes.ts", import.meta.url), "utf8").matchAll(
      /^ {2}route\("([^"]+)"/gm,
    ),
  ].map((match) => `/${(match[1] ?? "").replaceAll(/:[a-z_]+/g, "abc123")}`),
]
  // A route only a developer's browser asks for, answered with nothing
  .filter((path) => !path.startsWith("/.well-known/"));

describe("which handler claims which path", () => {
  // The app and the server share one site, and a function answers before the app's pages do
  it("leaves every page of the web app, and its own files, to the web app", () => {
    expect(WEB_PAGES).toContain("/recipes/abc123/v/abc123");
    const others = ["/kitchenware.csv", "/just-the-recipe", "/assets/entry.js"];
    const taken = [...WEB_PAGES, ...others].filter((path) =>
      [edge.config, fallback.config, api.config].some((config) => claimedBy(config, path)),
    );
    expect(taken).toEqual([]);
  });

  it.each(SERVED_PATHS)("%s is claimed by exactly one of the edge and the API", (path) => {
    const claims = [claimedBy(edge.config, path), claimedBy(api.config, path)];
    expect(claims.filter(Boolean)).toHaveLength(1);
  });

  it.each(SERVED_PATHS)("%s is claimed by exactly one of the fallback and the API", (path) => {
    const claims = [claimedBy(fallback.config, path), claimedBy(api.config, path)];
    expect(claims.filter(Boolean)).toHaveLength(1);
  });

  it("gives the sweep a schedule and no path", () => {
    expect(sweep.config).toEqual({ schedule: "@hourly" });
  });

  it("runs the AI queue's upkeep every minute, with no path", async () => {
    expect(queueSweep.config).toEqual({ schedule: "* * * * *" });
    expect(await (await queueSweep.default()).json()).toEqual({
      workers_down: 1,
      exhausted: 0,
      unserved: 2,
    });
  });
});

describe("the API function", () => {
  it("tries again on the next request after a failed start, instead of caching the failure", async () => {
    const { openApiAppFromEnv } = await import("../../api/apiEnv.ts");
    const request = new Request("https://sync.example.com/users/me");
    await expect(api.default(request)).rejects.toThrow("postgres://");
    await expect(api.default(request)).rejects.toThrow("postgres://");
    expect(openApiAppFromEnv).toHaveBeenCalledTimes(2);
  });
});

describe("the sweep function", () => {
  it("answers with what it did", async () => {
    const response = await sweep.default();
    expect(await response.json()).toEqual({
      finished: 2,
      cleared: 1,
      queue: { workers_down: 0, exhausted: 0, unserved: 0 },
      key_ids: ["k1"],
    });
  });
});

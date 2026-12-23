import { execFile } from "node:child_process";
import { mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildNetlify, missingSettings, planBuild } from "../build.ts";

const ROOT = fileURLToPath(new URL("../../../../../", import.meta.url));
const run = promisify(execFile);

describe("planBuild", () => {
  it.each([
    ["app", {}, { functions: false, migrate: false }],
    ["app", { CONTEXT: "production" }, { functions: false, migrate: false }],
    ["app", { CONTEXT: "production", CHEFE_BACKEND: "on" }, { functions: true, migrate: true }],
    [
      "app",
      { CONTEXT: "deploy-preview", CHEFE_BACKEND: "on" },
      { functions: false, migrate: false },
    ],
    [
      "app",
      { CONTEXT: "branch-deploy", CHEFE_BACKEND: "on" },
      { functions: false, migrate: false },
    ],
    [
      "app",
      { CONTEXT: "deploy-preview", CHEFE_BACKEND: "on", CHEFE_BACKEND_PREVIEWS: "on" },
      { functions: true, migrate: false },
    ],
    ["app", { CHEFE_BACKEND: "on" }, { functions: true, migrate: false }],
    ["console", { CONTEXT: "production" }, { functions: true, migrate: false }],
    ["console", { CONTEXT: "deploy-preview" }, { functions: false, migrate: false }],
  ] as const)("%s with %j builds %j", (site, env, expected) => {
    expect(planBuild(site, env)).toMatchObject(expected);
  });

  it("puts sync on the edge unless told to use a function", () => {
    expect(planBuild("app", { CHEFE_BACKEND: "on" }).sync).toBe("edge");
    expect(planBuild("app", { CHEFE_BACKEND: "on", CHEFE_SYNC: "function" }).sync).toBe("function");
  });
});

describe("missingSettings", () => {
  const app = {
    PUBLIC_URL: "https://x.example",
    CORS_ORIGINS: "https://x.example",
    WEBAUTHN_RP_ID: "x.example",
  };

  it("names what would fall back to a laptop's default", () => {
    expect(missingSettings("app", app)).toEqual([]);
    expect(missingSettings("app", { ...app, PUBLIC_URL: "" })).toEqual(["PUBLIC_URL"]);
    expect(missingSettings("console", app)).toEqual(["ADMIN_PUBLIC_URL", "NETLIFY_BLOBS_TOKEN"]);
  });
});

describe("the build script", { timeout: 60_000 }, () => {
  const script = (site: string, env: Record<string, string>) =>
    run(process.execPath, [join(ROOT, "packages/server/src/scripts/buildNetlify.ts"), site], {
      env: { PATH: process.env["PATH"], ...env },
    });

  // Only refusals run here: a build that succeeds writes into the repository
  it("refuses a site it does not know, and a server with settings left out", async () => {
    await expect(script("nope", {})).rejects.toMatchObject({
      stderr: expect.stringContaining("app or console"),
    });
    await expect(script("app", { CHEFE_BACKEND: "on" })).rejects.toMatchObject({
      stderr: expect.stringContaining("PUBLIC_URL, CORS_ORIGINS, WEBAUTHN_RP_ID"),
    });
  });
});

/**
 * Loads a bundle in a plain Node process, outside the repository (so it has no `node_modules` to
 * lean on), and calls it with no settings: what it says is its own first check.
 */
async function load(dir: string, file: string): Promise<{ config: unknown; answer: string }> {
  const probe = join(dir, "probe.mjs");
  await writeFile(
    probe,
    `globalThis.Netlify = { env: { get: () => undefined } };
const m = await import(${JSON.stringify(`./${file}`)});
let answer;
try {
  await m.default(new Request("https://x.example/users/me"), {});
  answer = "answered";
} catch (error) {
  answer = error.message;
}
console.log(JSON.stringify({ config: m.config, answer }));
`,
  );
  const { stdout } = await run(process.execPath, [probe], {
    env: { PATH: process.env["PATH"] },
  });
  return JSON.parse(stdout);
}

describe("buildNetlify", { timeout: 60_000 }, () => {
  let out = "";
  const app = () => join(out, "app");
  const console_ = () => join(out, "console");

  beforeAll(async () => {
    out = await mkdtemp(join(tmpdir(), "chefe-netlify-"));
    const env = { CHEFE_BACKEND: "on", AI_ENGINE: "workers" };
    await buildNetlify({ site: "app", plan: planBuild("app", env), root: ROOT, outDir: app() });
    await buildNetlify({
      site: "console",
      plan: planBuild("console", {}),
      root: ROOT,
      outDir: console_(),
    });
  }, 60_000);

  afterAll(() => rm(out, { recursive: true, force: true }));

  it("bundles the API and both sweeps, each loading on its own with its paths or schedule", async () => {
    const dir = join(app(), "functions");
    expect((await readdir(dir)).sort()).toEqual(["api.mjs", "queueSweep.mjs", "sweep.mjs"]);

    const api = await load(dir, "api.mjs");
    expect(api.config).toMatchObject({ path: expect.arrayContaining(["/recipes/extract"]) });
    expect(api.answer).toContain("STORAGE_ENGINE=netlify-blobs");
    expect((await load(dir, "sweep.mjs")).config).toEqual({ schedule: "@hourly" });
    expect((await load(dir, "queueSweep.mjs")).config).toEqual({ schedule: "* * * * *" });
  });

  it("bundles sync for the edge with nothing left to resolve there", async () => {
    const dir = join(app(), "edge-functions");
    const code = await readFile(join(dir, "sync.js"), "utf8");
    const imports = [...code.matchAll(/^import [^"]*"([^"]+)";$/gm)].map((match) => match[1]);
    expect(imports.filter((source) => !source?.startsWith("node:"))).toEqual([]);
    // Deno has no `require`
    expect(code).not.toMatch(/__require\("/);

    // The edge runtime reads the file as a module; here it needs the extension to say so
    await writeFile(join(dir, "sync.mjs"), code);
    const sync = await load(dir, "sync.mjs");
    expect(sync.config).toMatchObject({ path: ["/sync", "/books", "/books/*"] });
    expect(sync.answer).toBe("NETLIFY_PROJECT_ID is not set");
    await rm(join(dir, "sync.mjs"));
  });

  it("bundles the console with its stylesheet beside it", async () => {
    const dir = join(console_(), "functions");
    expect((await stat(join(dir, "admin.css"))).size).toBeGreaterThan(0);
    const admin = await load(dir, "admin.mjs");
    expect(admin.config).toEqual({ path: "/*" });
    expect(admin.answer).toContain("ADMIN_PUBLIC_URL");
    expect(await readdir(join(console_(), "public"))).toEqual([]);
  });

  it("moves sync to a Node function when asked, and leaves the edge empty", async () => {
    const env = { CHEFE_BACKEND: "on", CHEFE_SYNC: "function" };
    const outDir = join(out, "fallback");
    await buildNetlify({ site: "app", plan: planBuild("app", env), root: ROOT, outDir });

    expect(await readdir(join(outDir, "edge-functions"))).toEqual([]);
    const sync = await load(join(outDir, "functions"), "sync.mjs");
    expect(sync.answer).toBe("NETLIFY_PROJECT_ID is not set");
  });

  it("leaves out the every-minute job on a server with no AI workers", async () => {
    const env = { CHEFE_BACKEND: "on", AI_ENGINE: "none" };
    const outDir = join(out, "no-workers");
    await buildNetlify({ site: "app", plan: planBuild("app", env), root: ROOT, outDir });

    expect((await readdir(join(outDir, "functions"))).sort()).toEqual(["api.mjs", "sweep.mjs"]);
  });

  it("leaves a site without a server with empty folders, removing what was there", async () => {
    const outDir = join(out, "fallback");
    await buildNetlify({ site: "app", plan: planBuild("app", {}), root: ROOT, outDir });

    expect(await readdir(join(outDir, "functions"))).toEqual([]);
    expect(await readdir(join(outDir, "edge-functions"))).toEqual([]);
  });
});

describe("the netlify.toml files", () => {
  const toml = (path: string) => readFile(join(ROOT, path), "utf8");

  it("point each site at what its build writes", async () => {
    const appToml = await toml("netlify.toml");
    expect(appToml).toContain("buildNetlify.ts app");
    expect(appToml).toContain('directory = "packages/server/dist/netlify/app/functions"');
    expect(appToml).toContain('edge_functions = "packages/server/dist/netlify/app/edge-functions"');
    expect(appToml).toContain('publish = "packages/web/build/client"');

    const consoleToml = await toml("netlify/console/netlify.toml");
    expect(consoleToml).toContain("buildNetlify.ts console");
    expect(consoleToml).toContain('directory = "packages/server/dist/netlify/console/functions"');
    expect(consoleToml).toContain("console/functions/admin.css");
  });
});

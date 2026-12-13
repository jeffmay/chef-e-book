import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const SERVER_ROOT = fileURLToPath(new URL("../..", import.meta.url));

/**
 * Boots the server the way `npm run server` does, with plain `node`. Vitest transpiles TypeScript
 * itself, so only a real `node` process notices syntax or imports that type stripping can't handle.
 */
function startServer(): Promise<string> {
  const child = spawn(process.execPath, ["src/index.ts"], {
    cwd: SERVER_ROOT,
    env: { ...process.env, PORT: "0", STORAGE_ENGINE: "local-memory", DATABASE_URL: "memory://" },
  });
  let stdout = "";
  let stderr = "";

  return new Promise<string>((resolve, reject) => {
    child.stdout.on("data", (chunk: Buffer) => {
      stdout += chunk.toString();
      if (stdout.includes("listening")) resolve(stdout);
    });
    child.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString();
    });
    child.on("error", reject);
    child.on("close", (code) => reject(new Error(`Server exited with code ${code}:\n${stderr}`)));
  }).finally(() => child.kill());
}

describe("server startup", () => {
  it("starts under plain node", async () => {
    await expect(startServer()).resolves.toContain("Recipe Book sync server listening");
  }, 20_000);
});

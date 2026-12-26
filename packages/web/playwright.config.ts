/// <reference types="node" />

import { defineConfig, devices } from "@playwright/test";
import { secondServerEnv, SECOND_SERVER } from "./e2e/secondServerSettings.ts";
import { adminServerEnv, ADMIN_E2E } from "./e2e/serverAdminSettings.ts";

export default defineConfig({
  testDir: "./e2e",
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 2 : 0,
  workers: process.env.CI ? 1 : undefined,
  reporter: "html",
  use: {
    baseURL: "http://localhost:5173",
    trace: "on-first-retry",
  },
  projects: [
    {
      name: "chromium",
      use: { ...devices["Desktop Chrome"] },
    },
  ],
  webServer: [
    {
      command: "npm run dev",
      url: "http://localhost:5173",
      reuseExistingServer: !process.env.CI,
    },
    {
      // The sync server, in memory, for the specs that link to it.
      command: "node src/index.ts",
      cwd: "../server",
      url: "http://localhost:3001/.well-known/jwks.json",
      env: { STORAGE_ENGINE: "local-memory", AI_ENGINE: "none" },
      reuseExistingServer: !process.env.CI,
    },
    {
      // A second one, for linking two
      command: "node src/index.ts",
      cwd: "../server",
      url: `${SECOND_SERVER}/.well-known/jwks.json`,
      env: secondServerEnv(),
      reuseExistingServer: !process.env.CI,
    },
    {
      // Another, with a bootstrap admin and a fake model, for ServerAdmin.spec.ts
      command: "node src/testing/e2eServer.ts",
      cwd: "../server",
      url: `${ADMIN_E2E.server}/.well-known/jwks.json`,
      env: adminServerEnv(),
      reuseExistingServer: !process.env.CI,
    },
  ],
});

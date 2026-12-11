import { defineConfig } from "vitest/config";

export default defineConfig({
  // Tests see no `.env` files: a developer's own settings must not change what they find
  envDir: false,
  esbuild: {
    jsx: "automatic",
    jsxImportSource: "react",
  },
  test: {
    environment: "jsdom",
    globals: true,
    setupFiles: ["./src/testSetup.ts"],
    include: ["src/**/*.{test,spec}.{js,mjs,cjs,ts,mts,cts,jsx,tsx}"],
    exclude: ["**/e2e/**", "**/node_modules/**"],
  },
});

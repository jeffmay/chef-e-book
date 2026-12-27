import { reactRouter } from "@react-router/dev/vite";
import { defineConfig } from "vite";

/** Forwards the one path the app asks JustTheRecipe at, as `public/_redirects` does when deployed. */
const proxy = {
  "/just-the-recipe": {
    target: "https://www.justtherecipe.com",
    changeOrigin: true,
    rewrite: (path: string) => path.replace(/^\/just-the-recipe/, "/extractRecipeAtUrl"),
  },
};

export default defineConfig({
  plugins: [reactRouter()],
  envPrefix: "VITE_",
  // `.ts.net` lets a Tailscale name reach the dev server (`tailscale serve`); Vite refuses other hosts.
  server: { proxy, allowedHosts: [".ts.net"] },
  preview: { proxy },
  optimizeDeps: {
    // Bundled before the first page load. Vite's scan misses these (the shared workspace package
    // is not pre-bundled, so it does not look inside it), finds them as the app runs, and then
    // reloads the page, which loses whatever was typed: e2e specs fail on a cold start. Packages
    // only `shared` depends on are named through it, so Vite bundles the copy it uses (`shared`
    // has its own `nanoid` and `@noble/hashes`). Add any new one that Vite reports as "new
    // dependencies found" (`DEBUG=vite:deps`).
    include: [
      "y-indexeddb",
      "yjs",
      "arktype",
      "@simplewebauthn/browser",
      "lodash/isEqual",
      "parse-duration",
      "primereact/buttongroup",
      "primereact/column",
      "primereact/menu",
      "primereact/radiobutton",
      "primereact/treeselect",
      "primereact/treetable",
      "react-select",
      "react-select/creatable",
      "humanize-duration",
      "@recipe-book/shared > nanoid",
      "@recipe-book/shared > string-ts",
      "@recipe-book/shared > pluralize",
      "@recipe-book/shared > papaparse",
      "@recipe-book/shared > @noble/post-quantum/ml-dsa.js",
      "@recipe-book/shared > @noble/post-quantum/utils.js",
      "@recipe-book/shared > @noble/hashes/utils.js",
      "@recipe-book/shared > @noble/hashes/argon2.js",
      "@recipe-book/shared > @noble/hashes/sha2.js",
      "@recipe-book/shared > @noble/hashes/hmac.js",
    ],
  },
  ssr: {
    noExternal: ["primereact"],
  },
});

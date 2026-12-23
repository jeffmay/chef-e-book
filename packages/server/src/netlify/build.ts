/**
 * Bundles the functions a Netlify site deploys (docs/netlify-deploy.md). Netlify's own bundler
 * cannot take the sources as they are: the workspace packages are TypeScript reached through
 * links in `node_modules`, and it writes their compiled files over one another. So each function is
 * bundled here into one file that needs nothing else, and `netlify.toml` points at the output.
 */
import { cp, mkdir, rm } from "node:fs/promises";
import { builtinModules } from "node:module";
import { join } from "node:path";
import { build, type BuildOptions, type Plugin } from "esbuild";

/** The two Netlify sites: the web app with the server behind it, and the admin console. */
export type NetlifySite = "app" | "console";

export type Env = Readonly<Record<string, string | undefined>>;

/** What one build does, decided from the deploy's settings. */
export type BuildPlan = {
  /** Whether the site gets its functions; without them the app site is the web app alone. */
  functions: boolean;
  /** Where `/sync` and `/books` run: the edge, or a Node function if they do not fit there. */
  sync: "edge" | "function";
  /**
   * Whether the AI queue's every-minute upkeep is deployed. Only a server with AI workers has a
   * queue, and a run a minute uses up function calls and keeps a sleeping database awake.
   */
  queue: boolean;
  /** Whether to bring the admin database up to date: a production build of the app site only. */
  migrate: boolean;
  /** Why the plan is what it is, for the build log. */
  reason: string;
};

/**
 * What to build, from the environment Netlify builds in (`CONTEXT`) and the settings:
 * - the app site has a server only with `CHEFE_BACKEND=on`, so merging the config changes nothing
 *   until someone turns it on;
 * - previews and branch deploys share the site's Blobs with production (and usually its database),
 *   so they get no functions unless `CHEFE_BACKEND_PREVIEWS=on`, and never migrate;
 * - `CHEFE_SYNC=function` moves `/sync` and `/books` from the edge to a Node function.
 *
 * Outside Netlify there is no `CONTEXT`, and the functions are built (to try the bundles).
 */
export function planBuild(site: NetlifySite, env: Env): BuildPlan {
  const context = env["CONTEXT"];
  const sync = env["CHEFE_SYNC"] === "function" ? "function" : "edge";
  const queue = env["AI_ENGINE"] === "workers";
  if (site === "app" && env["CHEFE_BACKEND"] !== "on") {
    return { functions: false, sync, queue, migrate: false, reason: "CHEFE_BACKEND is not on" };
  }
  const production = context === "production";
  if (context !== undefined && !production && env["CHEFE_BACKEND_PREVIEWS"] !== "on") {
    return {
      functions: false,
      sync,
      queue,
      migrate: false,
      reason: `this is a ${context} build, which would use the production data`,
    };
  }
  return {
    functions: true,
    sync,
    queue,
    migrate: site === "app" && production,
    reason: context === undefined ? "a build outside Netlify" : `a ${context} build`,
  };
}

/**
 * Settings whose defaults suit a laptop, so a deploy that leaves one out would start and then fail,
 * or name the server `localhost` in every token it issues. A build with functions needs each one.
 */
const REQUIRED_SETTINGS = {
  app: ["PUBLIC_URL", "CORS_ORIGINS", "WEBAUTHN_RP_ID"],
  console: ["PUBLIC_URL", "CORS_ORIGINS", "ADMIN_PUBLIC_URL", "NETLIFY_BLOBS_TOKEN"],
} as const satisfies Record<NetlifySite, readonly string[]>;

/** The required settings of `site` that `env` leaves unset. */
export function missingSettings(site: NetlifySite, env: Env): string[] {
  return REQUIRED_SETTINGS[site].filter((name) => (env[name] ?? "") === "");
}

/** PGlite is the laptop's database, with files of its own; a function needs Postgres. */
const withoutPglite: Plugin = {
  name: "without-pglite",
  setup(plugin) {
    plugin.onResolve({ filter: /^@electric-sql\/pglite/ }, () => ({
      path: "pglite",
      namespace: "without-pglite",
    }));
    plugin.onLoad({ filter: /.*/, namespace: "without-pglite" }, () => ({
      contents:
        'export class PGlite { constructor() { throw new Error("A function needs a postgres:// DATABASE_URL"); } }',
      loader: "js",
    }));
  },
};

function nodeBundle(source: string, outfile: string): BuildOptions {
  return {
    entryPoints: [source],
    outfile,
    bundle: true,
    platform: "node",
    format: "esm",
    target: "node22",
    plugins: [withoutPglite],
    // Optional parts of `pg` that are not installed and never used here
    external: ["pg-native", "cloudflare:*"],
    // `pg` is CommonJS, so the bundle needs a `require` for Node's own modules
    banner: {
      js: 'import { createRequire } from "node:module"; const require = createRequire(import.meta.url);',
    },
    logLevel: "warning",
  };
}

/**
 * Deno has Node's modules only by their `node:` names, as imports. A library's `require` of one
 * cannot work there; the only one is papaparse's of `stream`, on a path the server never takes, so
 * it gets an empty module.
 */
const edgeBuiltins: Plugin = {
  name: "edge-builtins",
  setup(plugin) {
    const builtin = new RegExp(`^(${builtinModules.join("|")})$`);
    plugin.onResolve({ filter: builtin }, ({ path, kind }) =>
      kind === "require-call"
        ? { path, namespace: "no-require" }
        : { path: `node:${path}`, external: true },
    );
    plugin.onLoad({ filter: /.*/, namespace: "no-require" }, () => ({
      contents: "module.exports = {};",
      loader: "js",
    }));
  },
};

/** The edge runs on Deno: web standards, and Node's modules only by their `node:` names. */
function edgeBundle(source: string, outfile: string): BuildOptions {
  return {
    entryPoints: [source],
    outfile,
    bundle: true,
    platform: "neutral",
    format: "esm",
    target: "es2022",
    mainFields: ["module", "main"],
    conditions: ["worker", "browser"],
    plugins: [edgeBuiltins],
    external: ["node:*"],
    logLevel: "warning",
  };
}

/**
 * Writes the site's functions under `outDir` (`functions/`, and `edge-functions/` for the app),
 * replacing what was there. With `plan.functions` off the folders are left empty.
 */
export async function buildNetlify(options: {
  site: NetlifySite;
  plan: Readonly<BuildPlan>;
  /** The repository's root. */
  root: string;
  outDir: string;
}): Promise<void> {
  const { site, plan, root, outDir } = options;
  const server = join(root, "packages/server/src/netlify");
  const functions = join(outDir, "functions");
  const edge = join(outDir, "edge-functions");
  await rm(outDir, { recursive: true, force: true });
  await mkdir(functions, { recursive: true });
  // The app publishes the web build; the console has nothing static, but Netlify wants a folder
  await mkdir(site === "app" ? edge : join(outDir, "public"), { recursive: true });
  if (!plan.functions) return;

  if (site === "console") {
    await build(
      nodeBundle(join(server, "console-function/admin.ts"), join(functions, "admin.mjs")),
    );
    // The console reads its stylesheet from beside its own file
    await cp(join(root, "packages/admin/src/web/admin.css"), join(functions, "admin.css"));
    return;
  }

  const names = ["api", "sweep", ...(plan.queue ? ["queueSweep"] : [])];
  const nodeFunctions = names.map((name) =>
    nodeBundle(join(server, `functions/${name}.ts`), join(functions, `${name}.mjs`)),
  );
  const sync =
    plan.sync === "edge"
      ? edgeBundle(join(server, "edge-functions/sync.ts"), join(edge, "sync.js"))
      : nodeBundle(join(server, "fallback-functions/sync.ts"), join(functions, "sync.mjs"));
  await Promise.all([...nodeFunctions, sync].map((bundle) => build(bundle)));
}

/**
 * The last step of a Netlify build: `node packages/server/src/scripts/buildNetlify.ts app|console`.
 * Bundles the site's functions into `packages/server/dist/netlify/<site>/` and, for a production
 * build of the app site, then brings the admin database up to date (`docs/netlify-deploy.md`).
 * A failure fails the deploy, so what is live stays live.
 */
import { fileURLToPath } from "node:url";
import { migrate, openDb } from "@recipe-book/admin";
import { functionConfig } from "../api/apiEnv.ts";
import { buildNetlify, missingSettings, planBuild } from "../netlify/build.ts";

const site = process.argv[2];
if (site !== "app" && site !== "console") {
  console.error("Name the site to build: app or console");
  process.exit(1);
}

const root = fileURLToPath(new URL("../../../../", import.meta.url));
const plan = planBuild(site, process.env);
console.log(
  plan.functions
    ? `Building the ${site} site's functions (${plan.reason})`
    : `No functions for the ${site} site: ${plan.reason}`,
);
// Settings that would fail every request fail the deploy instead
if (plan.functions) {
  const missing = missingSettings(site, process.env);
  if (missing.length > 0) {
    console.error(`Set these on the site: ${missing.join(", ")} (docs/netlify-deploy.md)`);
    process.exit(1);
  }
  functionConfig(process.env);
}

await buildNetlify({
  site,
  plan,
  root,
  outDir: `${root}packages/server/dist/netlify/${site}`,
});

// Last, so the database only moves once everything that will use it has been built
if (plan.migrate) {
  const db = openDb(functionConfig(process.env).DATABASE_URL, { pool_max: 1 });
  try {
    const ran = await migrate(db);
    console.log(
      ran.length > 0 ? `Migrated: ${ran.join(", ")}` : "The admin database is up to date.",
    );
  } finally {
    await db.close();
  }
}

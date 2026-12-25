import { createBootstrapAdmin, getBootstrapAdmin, totpCode } from "@recipe-book/admin";
import { Companion } from "@recipe-book/shared";
import { type } from "arktype";
import config from "../envConfig.ts";
import { startServer } from "../startServer.ts";
import { fakeRunner, organizeEveryItem } from "@recipe-book/ai/testing";
import { fakeRecipeExtractor } from "./fakeRecipeExtractor.ts";

/**
 * The server the end-to-end tests run (`ServerAdmin` and `WebRecipe` in `packages/web/e2e/`): the
 * real server, with a bootstrap admin made from test credentials before the console opens, a fake
 * model that puts every ingredient it is asked about under its first candidate
 * (`organizeEveryItem`), and a fake reader that finds the same recipe on every web page
 * (`fakeRecipeExtractor`).
 * Never for real use.
 */
export const E2eAdminSettings = Companion(
  "E2eAdminSettings",
  type({
    E2E_ADMIN_USERNAME: "string > 0",
    E2E_ADMIN_PASSWORD: "string >= 12",
    E2E_ADMIN_TOTP_SECRET: "string > 0",
  }),
);
export type E2eAdminSettings = typeof E2eAdminSettings.type.infer;

const settings = E2eAdminSettings.type.assert(process.env);

await startServer({
  config,
  aiRunner: fakeRunner(organizeEveryItem).runner,
  recipeExtractor: fakeRecipeExtractor().extractor,
  interactive: false,
  async seed(db, box) {
    if ((await getBootstrapAdmin(db)) !== undefined) return;
    // A code from the step before, so the tests' first login (this step) is not a reused code
    const now = Date.now();
    await createBootstrapAdmin(
      { db, box, now: () => now },
      {
        username: settings.E2E_ADMIN_USERNAME,
        password: settings.E2E_ADMIN_PASSWORD,
        totp_secret: settings.E2E_ADMIN_TOTP_SECRET,
        totp_code: totpCode(settings.E2E_ADMIN_TOTP_SECRET, now - 30_000),
      },
    );
  },
});

import { readFile } from "node:fs/promises";
import { expect, test, type Page } from "@playwright/test";
import { type } from "arktype";
import { ADMIN_E2E, totpNow } from "./serverAdminSettings.ts";

/** Two ingredients, so organizing has something to ask: one is a kind of the other. */
const CHEESE_EXPORT = JSON.stringify({
  format: "chefe_book_export",
  format_version: 1,
  exported_at: 1_797_227_342_956,
  ingredients: [
    ingredient("--e2e-cheese", "Cheese"),
    ingredient("-e2e-cheddar", "Smoked Cheddar Cheese"),
  ],
  containers: [],
  labels: [],
  recipe_labels: [],
  recipe_folders: [],
  recipes: [],
  missing_references: [],
});

function ingredient(id: string, name: string) {
  return {
    kind: "ingredient",
    id,
    name,
    default_measurement_value: { value: { numerator: 1, denominator: 1 }, unit: "cup" },
    labels: [],
  };
}

/** Gives a page a virtual passkey authenticator, as Chrome's DevTools can. */
async function virtualAuthenticator(page: Page) {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("WebAuthn.enable");
  await cdp.send("WebAuthn.addVirtualAuthenticator", {
    options: {
      protocol: "ctap2",
      transport: "internal",
      hasResidentKey: true,
      hasUserVerification: true,
      isUserVerified: true,
      automaticPresenceSimulation: true,
    },
  });
}

/** One line of the server's outbox. */
const OutboxMessage = type({ to: "string", code: "string" });

/** The code the server sent to `to`, read from its outbox file once it is there. */
async function codeSentTo(to: string): Promise<string> {
  let code: string | undefined;
  await expect
    .poll(async () => {
      const lines = await readFile(ADMIN_E2E.outbox, "utf8").catch(() => "");
      for (const line of lines.split("\n")) {
        if (line.trim() === "") continue;
        const message = OutboxMessage(JSON.parse(line));
        if (!(message instanceof type.errors) && message.to === to) code = message.code;
      }
      return code;
    })
    .toBeDefined();
  if (code === undefined) throw new Error(`No code was sent to ${to}`);
  return code;
}

test("a book user asks for a license, an admin approves it, and their AI import is traced", async ({
  browser,
}) => {
  const username = `ada-${Date.now().toString(36)}`;
  const email = `${username}@example.com`;

  // The book user joins the server and asks for a license, checking an email address
  const app = await (await browser.newContext()).newPage();
  app.on("pageerror", (e) => {
    throw e;
  });
  await virtualAuthenticator(app);
  await app.goto("/", { waitUntil: "networkidle" });
  await app.fill("#select-user-name", "Ada");
  await app.click('button:has-text("Add book user")');
  await app.fill("#select-book-name", "Family");
  await app.click('button:has-text("Create book")');
  await expect(app.getByRole("button", { name: /Undo/ })).toBeVisible();
  await app.goto("/profile");
  await app.fill("#linked-servers-address", ADMIN_E2E.server);
  await app.fill("#linked-servers-username", username);
  await app.click('button:has-text("Link with a passkey")');
  const section = app.getByRole("region", { name: `Server AI on ${ADMIN_E2E.server}` });
  await expect(section.getByRole("button", { name: "Ask for a license" })).toBeVisible();
  await section.getByLabel("Email address").fill(email);
  await section.getByRole("button", { name: "Send a code" }).click();
  await section.getByLabel(`Code sent to ${email}`).fill(await codeSentTo(email));
  await section.getByRole("button", { name: "Check the code" }).click();
  await section.getByRole("button", { name: "Ask for a license" }).click();
  await expect(section.getByText(/You asked for unlimited/)).toBeVisible();

  // The bootstrap admin logs in to the console and approves it
  const admin = await (await browser.newContext()).newPage();
  await admin.goto(`${ADMIN_E2E.console}/login`);
  await admin.getByLabel("Username").fill(ADMIN_E2E.username);
  await admin.getByLabel("Password").fill(ADMIN_E2E.password);
  await admin.getByLabel("Code from your authenticator app").fill(totpNow(ADMIN_E2E.totpSecret));
  await admin.getByRole("button", { name: "Log in" }).click();
  await admin.goto(`${ADMIN_E2E.console}/license-requests`);
  const request = admin.getByRole("row").filter({ hasText: username });
  await request.getByRole("button", { name: "✔︎ Approve" }).click();
  // Approving opens the new group, named after the server user, with the license running
  await expect(admin.getByRole("heading", { name: username })).toBeVisible();
  await expect(admin.getByRole("row").filter({ hasText: "unlimited" })).toContainText("running");

  // The book user sees the license, and the badge beside their name
  await section.getByRole("button", { name: "Check again" }).click();
  await expect(section.getByText("You can use Server AI here.")).toBeVisible();
  await expect(app.getByTitle("Server powered! (can use AI features)").first()).toBeVisible();

  // An ingredients import, organized by the server's model as a job
  await app.getByLabel("Navigation menu").click();
  await app.getByRole("link", { name: "Ingredients" }).click();
  await app
    .getByRole("button", { name: /Import/ })
    .first()
    .click();
  await app.locator("#import-file").setInputFiles({
    name: "cheese.json",
    mimeType: "application/json",
    buffer: Buffer.from(CHEESE_EXPORT),
  });
  await app.getByRole("checkbox", { name: "Use server AI" }).check();
  await app.getByRole("checkbox", { name: "Organize ingredients" }).check();
  await app.getByRole("button", { name: "Next" }).click();
  await expect(
    app.getByRole("checkbox", { name: "Put Smoked Cheddar Cheese under Cheese" }),
  ).toBeChecked();
  await app.getByRole("dialog").getByRole("button", { name: "Import", exact: true }).click();
  await expect(app.getByRole("dialog")).toContainText(/Imported|import/i);

  // The admin finds the job, traced, on the console
  await admin.goto(`${ADMIN_E2E.console}/jobs`);
  const job = admin.getByRole("row").filter({ hasText: username });
  await expect(job).toContainText("done");
  await job.getByRole("link").first().click();
  await expect(admin.getByText("Smoked Cheddar Cheese").first()).toBeAttached();
  await expect(admin.getByRole("cell", { name: "fake" }).first()).toBeVisible();
});

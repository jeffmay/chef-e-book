import { expect, test, type Page } from "@playwright/test";
import { ADMIN_E2E } from "./serverAdminSettings.ts";

/** One ingredient, enough to reach the import dialog's options. */
const EXPORT = JSON.stringify({
  format: "chefe_book_export",
  format_version: 1,
  exported_at: 1_797_227_342_956,
  ingredients: [
    {
      kind: "ingredient",
      id: "--e2e-cheese",
      name: "Cheese",
      default_measurement_value: { value: { numerator: 1, denominator: 1 }, unit: "cup" },
      labels: [],
    },
  ],
  containers: [],
  labels: [],
  recipe_labels: [],
  recipe_folders: [],
  recipes: [],
  missing_references: [],
});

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

test("a server is linked from the Servers menu, which opens over an import it cannot help", async ({
  page,
}) => {
  page.on("pageerror", (e) => {
    throw e;
  });
  await virtualAuthenticator(page);
  await page.goto("/", { waitUntil: "networkidle" });
  await page.fill("#select-user-name", "Ada");
  await page.click('button:has-text("Add book user")');
  await page.fill("#select-book-name", "Family");
  await page.click('button:has-text("Create book")');
  await expect(page.getByRole("button", { name: /Undo/ })).toBeVisible();

  // "Connect to Server" lands on the link form, ready to type the address
  const userMenu = page.getByLabel("User menu for Ada");
  await userMenu.click();
  await page.getByRole("menuitem", { name: "Servers" }).hover();
  await page.getByRole("button", { name: "🔌 Connect to Server" }).click();
  const address = page.getByLabel("Server address");
  await expect(address).toBeFocused();
  await address.fill(ADMIN_E2E.server);
  await page.getByLabel("Username").fill(`ada-${Date.now().toString(36)}`);
  await expect(page.getByLabel("Use this server for AI")).toBeChecked();
  await page.getByRole("button", { name: "Link with a passkey" }).click();
  await expect(page.getByText(/^Synced at /)).toBeVisible();

  // Its AI needs a license this user does not have: asking for it opens the menu over the dialog
  await page.getByLabel("Navigation menu").click();
  await page.getByRole("link", { name: "Ingredients" }).click();
  await page
    .getByRole("button", { name: /Import/ })
    .first()
    .click();
  await page.locator("#import-file").setInputFiles({
    name: "cheese.json",
    mimeType: "application/json",
    buffer: Buffer.from(EXPORT),
  });
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByText(/You have no Server AI license there/)).toBeVisible();
  const row = page.getByRole("listitem", { name: ADMIN_E2E.server });
  await expect(row).toBeHidden();
  // `check` would insist the box ends up ticked, and it must not
  await dialog.getByRole("checkbox", { name: "Use server AI" }).click();

  await expect(row).toBeVisible();
  await expect(row.getByRole("alert")).toContainText("You have no Server AI license there");
  await expect(row.getByRole("img", { name: "Receives AI requests" })).toBeVisible();
  await expect(row.getByText("Connected")).toBeVisible();
  // Nothing of the dialog is over the menu, so it can be pressed
  await row.getByRole("alert").click({ trial: true });

  // Closing the menu clears the error, and leaves the import where it was
  await page.keyboard.press("Escape");
  await expect(row).toBeHidden();
  await expect(dialog).toBeVisible();
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await userMenu.click();
  await page.getByRole("menuitem", { name: "Servers" }).hover();
  await expect(row).toBeVisible();
  await expect(row.getByRole("alert")).toHaveCount(0);

  // Choosing "Servers" itself opens the page
  await page.getByRole("menuitem", { name: "Servers" }).click();
  await expect(page.getByRole("heading", { name: "Servers", level: 1 })).toBeVisible();
});

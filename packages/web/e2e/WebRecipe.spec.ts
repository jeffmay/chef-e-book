import { expect, test } from "@playwright/test";
import { ADMIN_E2E } from "./serverAdminSettings.ts";

/** The page the recipe is said to be on: the server's fake reader finds the same one everywhere. */
const RECIPE_PAGE = "https://recipes.example.com/banana-bread";

test("a recipe is read from a web page by a linked server, imported, and opened", async ({
  page,
}) => {
  page.on("pageerror", (e) => {
    throw e;
  });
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
  await page.goto("/", { waitUntil: "networkidle" });
  await page.fill("#select-user-name", "Ada");
  await page.click('button:has-text("Add book user")');
  await page.fill("#select-book-name", "Family");
  await page.click('button:has-text("Create book")');
  await expect(page.getByRole("button", { name: /Undo/ })).toBeVisible();

  // With no server linked, the page says what to do about it
  await page.getByRole("button", { name: "New Recipe" }).click();
  await page.getByRole("link", { name: "Link a server" }).click();
  await page.fill("#linked-servers-address", ADMIN_E2E.server);
  await page.fill("#linked-servers-username", `ada-${Date.now().toString(36)}`);
  await page.click('button:has-text("Link with a passkey")');
  await expect(
    page.getByRole("region", { name: `Server AI on ${ADMIN_E2E.server}` }),
  ).toBeVisible();

  // The recipes page's New Recipe leads to the same page
  await page.getByLabel("Navigation menu").click();
  await page.getByRole("link", { name: "Recipes" }).click();
  await page.getByRole("button", { name: "New Recipe" }).first().click();
  await expect(page.getByRole("heading", { name: "From a web page" })).toBeVisible();

  await page.getByLabel("Address").fill("https://recipes.example.com/nothing-here");
  await page.getByRole("button", { name: "Get the recipe" }).click();
  await expect(page.getByRole("alert")).toHaveText(/No recipe was found on that page/);

  await page.getByLabel("Address").fill(RECIPE_PAGE);
  await page.getByRole("button", { name: "Get the recipe" }).click();
  const dialog = page.getByRole("dialog", { name: "Import from recipes.example.com" });
  await dialog.getByRole("button", { name: "Next" }).click();
  await expect(dialog).toContainText("Banana Bread");
  await dialog.getByRole("button", { name: "Import", exact: true }).click();
  await dialog.getByRole("button", { name: "Open the recipe" }).click();

  await expect(page).toHaveURL(/\/recipes\/[^/]{12}$/);
  await expect(page.getByRole("heading", { name: "Banana Bread" })).toBeVisible();
  await expect(page.getByText("Mash the bananas into the flour.")).toBeVisible();

  // The recipes page's import dialog reads web pages too, and knows the recipe it has just made
  await page.getByLabel("Navigation menu").click();
  await page.getByRole("link", { name: "Recipes" }).click();
  await page.getByRole("button", { name: "Import recipes" }).click();
  const importing = page.getByRole("dialog", { name: "Import recipes" });
  await importing.getByRole("radio", { name: "From a web page (URL)" }).check();
  await importing.getByLabel("Address").fill(RECIPE_PAGE);
  await importing.getByLabel("Address").press("Enter");
  await expect(importing.getByRole("checkbox", { name: "Use server AI" })).not.toBeChecked();
  await importing.getByRole("button", { name: "Next" }).click();
  // Read again without AI, the page gives the version the book already has: nothing to import
  await expect(importing).toContainText("Banana Bread");
  await expect(importing.getByRole("button", { name: "Import", exact: true })).toBeDisabled();
});

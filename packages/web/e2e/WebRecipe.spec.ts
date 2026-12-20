import { expect, test, type Page } from "@playwright/test";
import { ADMIN_E2E } from "./serverAdminSettings.ts";

const RECIPE_PAGE = "https://recipes.example.com/banana-bread";

/** What JustTheRecipe answers for `RECIPE_PAGE`; the real one is never asked. */
const ANSWER = {
  name: "Banana Bread",
  sourceUrl: RECIPE_PAGE,
  ingredients: [{ name: "flour" }],
  instructions: [{ type: "step", text: "Mash the bananas into the flour." }],
};

/** Someone new on this device, with an empty book open. */
async function openBook(page: Page) {
  page.on("pageerror", (e) => {
    throw e;
  });
  await page.goto("/", { waitUntil: "networkidle" });
  await page.fill("#select-user-name", "Ada");
  await page.click('button:has-text("Add book user")');
  await page.fill("#select-book-name", "Family");
  await page.click('button:has-text("Create book")');
  await expect(page.getByRole("button", { name: /Undo/ })).toBeVisible();
}

async function goToRecipes(page: Page) {
  await page.getByLabel("Navigation menu").click();
  await page.getByRole("link", { name: "Recipes" }).click();
}

/** Imports the recipe at `RECIPE_PAGE` from the creator, and opens it. */
async function importFromCreator(page: Page) {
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
}

test("a recipe is read from a web page with no server linked, imported, and opened", async ({
  page,
}) => {
  await page.route("**/just-the-recipe?*", async (route) => {
    const asked = new URL(route.request().url()).searchParams.get("url");
    await (asked === RECIPE_PAGE
      ? route.fulfill({ json: ANSWER })
      : route.fulfill({ status: 404, body: "Unable to find a valid recipe at the given URL." }));
  });
  await openBook(page);
  await page.getByRole("button", { name: "New Recipe" }).click();
  await page.getByLabel("Address").fill("https://recipes.example.com/nothing-here");
  await page.getByRole("button", { name: "Get the recipe" }).click();
  await expect(page.getByRole("alert")).toHaveText(/No recipe was found on that page/);
  await importFromCreator(page);

  // The recipes page's import dialog reads web pages too, and knows the recipe it has just made
  await goToRecipes(page);
  await page.getByRole("button", { name: "Import recipes" }).click();
  const importing = page.getByRole("dialog", { name: "Import recipes" });
  await importing.getByRole("radio", { name: "From a web page (URL)" }).check();
  await importing.getByLabel("Address").fill(RECIPE_PAGE);
  await importing.getByLabel("Address").press("Enter");
  await importing.getByRole("button", { name: "Next" }).click();
  // Read again without AI, the page gives the version the book already has: nothing to import
  await expect(importing).toContainText("Banana Bread");
  await expect(importing.getByRole("button", { name: "Import", exact: true })).toBeDisabled();
});

test("a linked server reads the page when the app's own host does not forward to JustTheRecipe", async ({
  page,
}) => {
  // Such a host answers every path with the app
  await page.route("**/just-the-recipe?*", (route) =>
    route.fulfill({ contentType: "text/html", body: "<!DOCTYPE html><html></html>" }),
  );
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
  await openBook(page);
  await page.goto("/profile");
  await page.fill("#linked-servers-address", ADMIN_E2E.server);
  await page.fill("#linked-servers-username", `ada-${Date.now().toString(36)}`);
  await page.click('button:has-text("Link with a passkey")');
  await expect(
    page.getByRole("region", { name: `Server AI on ${ADMIN_E2E.server}` }),
  ).toBeVisible();

  await goToRecipes(page);
  await page.getByRole("button", { name: "New Recipe" }).first().click();
  await importFromCreator(page);
});

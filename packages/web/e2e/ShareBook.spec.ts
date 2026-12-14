import { expect, test, type Page } from "@playwright/test";

/** The sync server the config starts beside the web app. */
const SERVER = "http://localhost:3001";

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

async function linkServer(page: Page, username: string) {
  await page.goto("/profile");
  await page.fill("#linked-servers-address", SERVER);
  await page.fill("#linked-servers-username", username);
  await page.click('button:has-text("Link with a passkey")');
  await expect(page.getByText(/^Synced at /)).toBeVisible();
}

/** Everyone on a browser shares its cookies, so a user coming back logs in to the server again. */
async function logInAgain(page: Page) {
  await page.goto("/profile");
  await page.click('button:has-text("Log in")');
  await expect(page.getByText(/^Synced at /)).toBeVisible();
}

async function switchTo(page: Page, from: string, to: string) {
  await page.click(`[aria-label="User menu for ${from}"]`);
  await page.click('button:has-text("Switch user")');
  await page.click(`[aria-label="Continue as ${to}"]`);
  await page.click('[aria-label="Open book Family"]');
}

test("a second user on the device asks for a role on a shared book, and the owner approves", async ({
  browser,
}) => {
  const stamp = Date.now().toString(36);
  const context = await browser.newContext();
  const page = await context.newPage();
  page.on("pageerror", (e) => {
    throw e;
  });
  await virtualAuthenticator(page);

  // Ada makes a book and puts it on her server, becoming its owner there.
  await page.goto("/", { waitUntil: "networkidle" });
  await page.fill("#select-user-name", "Ada");
  await page.click('button:has-text("Add book user")');
  await page.fill("#select-book-name", "Family");
  await page.click('button:has-text("Create book")');
  await linkServer(page, `ada-${stamp}`);
  await page.goto("/settings");
  await page.click(`button:has-text("Put this book on ${SERVER}")`);
  await expect(page.getByText(/You are an owner here/)).toBeVisible();

  // Bob uses the same device: he sees the book, but has no role on it on the server.
  await page.click('[aria-label="User menu for Ada"]');
  await page.click('button:has-text("Switch user")');
  await page.fill("#select-user-name", "Bob");
  await page.click('button:has-text("Add book user")');
  await page.click('[aria-label="Open book Family"]');
  await linkServer(page, `bob-${stamp}`);
  await page.goto("/settings");
  await expect(page.getByText("You have no role on this book here.")).toBeVisible();
  await expect(page.getByText("Its owners: Ada.")).toBeVisible();
  await page.click('button:has-text("Ask for a role")');
  await expect(page.getByText(/You asked to be an editor/)).toBeVisible();

  // Ada approves.
  await switchTo(page, "Bob", "Ada");
  await logInAgain(page);
  await page.goto("/settings");
  await expect(page.getByText(/Bob asks to be an editor/)).toBeVisible();
  await page.click('button:has-text("Approve Bob")');
  await expect(page.getByText(/Bob asks to be an editor/)).toBeHidden();

  // Bob is an editor now.
  await switchTo(page, "Ada", "Bob");
  await logInAgain(page);
  await page.goto("/settings");
  await expect(page.getByText("You are an editor here.")).toBeVisible();

  await context.close();
});

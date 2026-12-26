import { expect, test, type BrowserContext, type CDPSession, type Page } from "@playwright/test";
import { SECOND_SERVER } from "./secondServerSettings.ts";

/** The sync server the config starts beside the web app. */
const SERVER = "http://localhost:3001";

/** Gives a page a virtual passkey authenticator, as Chrome's DevTools can. */
async function virtualAuthenticator(page: Page): Promise<{ cdp: CDPSession; id: string }> {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("WebAuthn.enable");
  const { authenticatorId } = await cdp.send("WebAuthn.addVirtualAuthenticator", {
    options: {
      protocol: "ctap2",
      transport: "internal",
      hasResidentKey: true,
      hasUserVerification: true,
      isUserVerified: true,
      automaticPresenceSimulation: true,
    },
  });
  return { cdp, id: authenticatorId };
}

async function addUserAndBook(page: Page, name: string) {
  await page.goto("/", { waitUntil: "networkidle" });
  await page.fill("#select-user-name", name);
  await page.click('button:has-text("Add book user")');
  await page.fill("#select-book-name", "Family");
  await page.click('button:has-text("Create book")');
  await expect(page.getByRole("button", { name: /Undo/ })).toBeVisible();
}

async function newPage(context: BrowserContext): Promise<Page> {
  const page = await context.newPage();
  page.on("pageerror", (e) => {
    throw e;
  });
  return page;
}

test("links a server from one device and approves a second", async ({ browser }) => {
  const username = `ada-${Date.now().toString(36)}`;

  // The laptop: a user made here joins the server with a new passkey.
  const laptopContext = await browser.newContext();
  const laptop = await newPage(laptopContext);
  const laptopKeys = await virtualAuthenticator(laptop);
  await addUserAndBook(laptop, "Ada");
  await laptop.goto("/servers");
  await laptop.fill("#linked-servers-address", SERVER);
  await laptop.fill("#linked-servers-username", username);
  await laptop.click('button:has-text("Link with a passkey")');
  await expect(laptop.getByText(/^Synced at /)).toBeVisible();
  await expect(laptop.getByText(SERVER, { exact: true })).toBeVisible();

  // Unlinking and linking again logs in with the passkey made just now. This comes before the
  // tablet copies it, since each use of one copy puts the other's signature counter behind.
  await laptop.click(`button[aria-label="Unlink ${SERVER}"]`);
  await laptop.getByRole("button", { name: "Unlink", exact: true }).click();
  await expect(
    laptop.getByText("Your account is only on this device.", { exact: false }),
  ).toBeVisible();
  await laptop.click('button:has-text("Link with a passkey")');
  await expect(laptop.getByText(/^Synced at /)).toBeVisible();

  // The tablet: another browser, holding the same passkey (as a synced passkey would be).
  const { credentials } = await laptopKeys.cdp.send("WebAuthn.getCredentials", {
    authenticatorId: laptopKeys.id,
  });
  expect(credentials).toHaveLength(1);
  const tabletContext = await browser.newContext();
  const tablet = await newPage(tabletContext);
  const tabletKeys = await virtualAuthenticator(tablet);
  for (const credential of credentials) {
    await tabletKeys.cdp.send("WebAuthn.addCredential", {
      authenticatorId: tabletKeys.id,
      credential,
    });
  }
  await tablet.goto("/", { waitUntil: "networkidle" });
  await tablet.fill("#select-user-server", SERVER);
  await tablet.fill("#select-user-username", username);
  await tablet.click('button:has-text("Log in with a passkey")');
  // The account came over: the tablet opens as Ada, at the book picker.
  await tablet.fill("#select-book-name", "Kitchen");
  await tablet.click('button:has-text("Create book")');
  await tablet.goto("/servers");
  await expect(
    tablet.getByText("This device is waiting for approval.", { exact: false }),
  ).toBeVisible();

  // Back on the laptop, the tablet asks to join; approving it lets the tablet change the account.
  await laptop.click('button:has-text("Sync now")');
  const approve = laptop.getByRole("button", { name: /^Approve / });
  await expect(approve).toBeVisible();
  await approve.click();
  await expect(approve).toBeHidden();

  await tablet.click('button:has-text("Sync now")');
  await expect(
    tablet.getByText("This device is waiting for approval.", { exact: false }),
  ).toBeHidden();
  await tablet.goto("/profile");
  await expect(tablet.locator("#profile-name-input")).toHaveValue("Ada");
  await tablet.fill("#profile-name-input", "Ada L.");
  await tablet.click('button:has-text("Save name")');
  await expect(tablet.getByText("Name saved.")).toBeVisible();

  // The laptop hears of it on its next sync.
  await laptop.click('button:has-text("Sync now")');
  await expect(laptop.getByLabel("User menu for Ada L.")).toBeVisible();

  await laptopContext.close();
  await tabletContext.close();
});

test("links a second server with the same authenticator", async ({ browser }) => {
  const username = `grace-${Date.now().toString(36)}`;
  const context = await browser.newContext();
  const page = await newPage(context);
  const keys = await virtualAuthenticator(page);
  await addUserAndBook(page, "Grace");
  await page.goto("/servers");

  const entry = (server: string) => page.locator(".linked-servers__server", { hasText: server });
  async function link(server: string) {
    await page.fill("#linked-servers-address", server);
    await page.fill("#linked-servers-username", username);
    await page.click('button:has-text("Link with a passkey")');
    await expect(entry(server).getByText(/^Synced at /)).toBeVisible();
  }
  async function unlink(server: string) {
    await page.click(`button[aria-label="Unlink ${server}"]`);
    await page.getByRole("button", { name: "Unlink", exact: true }).click();
    await expect(entry(server)).toBeHidden();
  }

  await link(SERVER);
  await link(SECOND_SERVER);
  // A passkey each: the second did not replace the first, as one with the same user handle would.
  const { credentials } = await keys.cdp.send("WebAuthn.getCredentials", {
    authenticatorId: keys.id,
  });
  expect(new Set(credentials.map((c) => c.userHandle)).size).toBe(2);

  // Each server still logs in with its own, so both can be linked again.
  for (const server of [SERVER, SECOND_SERVER]) {
    await unlink(server);
    await link(server);
  }
  await context.close();
});

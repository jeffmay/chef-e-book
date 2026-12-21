import {
  AiJobId,
  createBootstrapAdmin,
  generateTotpSecret,
  migrate,
  openDb,
  SecretBox,
  totpCode,
  type Db,
} from "@recipe-book/admin";
import { fixedId, testUser, testUserDoc } from "@recipe-book/shared";
import { afterEach, describe, expect, it } from "vitest";
import * as Y from "yjs";
import { parseServerConfig } from "../../config.ts";
import { createMemoryCoordination } from "../../coordination/coordination.ts";
import { LocalMemoryStore } from "../../storage/localMemory.ts";
import { createDatabaseJobControl, openConsoleApp } from "../openConsoleApp.ts";

const ADMIN_URL = "https://admin.example.com";
const CHEAP = { m: 64, t: 1, p: 1 };
const open: Db[] = [];
afterEach(async () => {
  await Promise.all(open.splice(0).map((db) => db.close()));
});

async function setup(clientAddress?: (request: Request) => string | undefined) {
  const db = await openDb("memory://");
  open.push(db);
  await migrate(db);
  const clock = { now: 1_800_000_000_000 };
  const box = SecretBox.generate();
  const stores = {
    books: new LocalMemoryStore(),
    users: new LocalMemoryStore(),
    auth_state: new LocalMemoryStore(),
    book_access: new LocalMemoryStore(),
    server_keys: new LocalMemoryStore(),
  };
  const config = parseServerConfig({
    PUBLIC_URL: "https://sync.example.com",
    ADMIN_PUBLIC_URL: ADMIN_URL,
    STORAGE_ENGINE: "local-memory",
  });
  const app = await openConsoleApp({
    config,
    db,
    stores,
    box,
    coordination: createMemoryCoordination(() => clock.now),
    passwordParams: CHEAP,
    now: () => clock.now,
    ...(clientAddress !== undefined && { clientAddress }),
  });
  const secret = generateTotpSecret();
  await createBootstrapAdmin(
    { db, box, passwordParams: CHEAP, now: () => clock.now },
    {
      username: "root",
      password: "correct horse battery",
      totp_secret: secret,
      totp_code: totpCode(secret, clock.now),
    },
  );
  const logIn = async (): Promise<string> => {
    clock.now += 31_000; // the next TOTP step: each code works once
    const response = await app.request("/login", {
      method: "POST",
      headers: { Origin: ADMIN_URL, "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        username: "root",
        password: "correct horse battery",
        code: totpCode(secret, clock.now),
      }),
    });
    expect(response.status).toBe(303);
    const cookie = response.headers.getSetCookie()[0]?.split(";")[0];
    if (cookie === undefined) throw new Error("No session cookie");
    return cookie;
  };
  return { app, db, stores, clock, logIn };
}

describe("openConsoleApp", () => {
  it("logs the bootstrap admin in and shows the overview", async () => {
    const { app, logIn } = await setup();
    const cookie = await logIn();
    const overview = await app.request("/", { headers: { Cookie: cookie } });
    expect(overview.status).toBe(200);
    expect(await overview.text()).toContain("root");
    expect((await app.request("/admins")).status).toBe(303);
  });

  it("reads a book user's account from the server's own stores", async () => {
    const { app, db, stores, logIn } = await setup();
    const ada = testUser("ada", "Ada Lovelace");
    await stores.users.save(ada.user_id, Y.encodeStateAsUpdate(testUserDoc(ada)));
    await db.query(
      "INSERT INTO book_users (id, username, created_at, last_seen_at) VALUES ($1, $2, 1, 1)",
      [ada.user_id, "ada"],
    );
    const cookie = await logIn();

    const page = await app.request(`/book-users/${ada.user_id}`, { headers: { Cookie: cookie } });

    expect(page.status).toBe(200);
    expect(await page.text()).toContain("Ada Lovelace");
  });

  it("limits login attempts per visitor with the address the platform gives, shared through coordination", async () => {
    const { app } = await setup((request) => request.headers.get("x-test-ip") ?? undefined);
    const wrong = (ip: string, username: string) =>
      app.request("/login", {
        method: "POST",
        headers: {
          Origin: ADMIN_URL,
          "content-type": "application/x-www-form-urlencoded",
          "x-test-ip": ip,
        },
        body: new URLSearchParams({ username, password: "wrong", code: "000000" }),
      });
    for (let i = 0; i < 20; i++) expect((await wrong("203.0.113.7", `guess${i}`)).status).toBe(401);
    expect((await wrong("203.0.113.7", "root")).status).toBe(429);
    expect((await wrong("198.51.100.2", "someone")).status).toBe(401);
  });
});

describe("createDatabaseJobControl", () => {
  it("names the model, stops nothing in flight and knows no loaded models", async () => {
    const control = createDatabaseJobControl("gemma4");
    expect(control.model).toBe("gemma4");
    expect(control.stop(fixedId(AiJobId, "job"))).toBeUndefined();
    expect(await control.loadedModels()).toEqual([]);
  });
});

import { migrate, openDb, type Db } from "@recipe-book/admin";
import { testUser } from "@recipe-book/shared";
import { type } from "arktype";
import { afterEach, describe, expect, it } from "vitest";
import * as Y from "yjs";
import { createDisabledRunner } from "../../ai/aiRunner.ts";
import { createVerifyKeyReader } from "../../auth/verifyKeys.ts";
import { parseServerConfig } from "../../config.ts";
import { createSyncApp } from "../../edge/createSyncApp.ts";
import { LocalMemoryStore } from "../../storage/localMemory.ts";
import { b64, ISSUER, RP_ID, signUp, syncBook, WEB_ORIGIN } from "../../testing/testServer.ts";
import { openApiApp } from "../openApiApp.ts";

const DAY = 24 * 60 * 60 * 1000;
const JwksAnswer = type({ keys: type({ kid: "string" }).array() });

const open: Db[] = [];
afterEach(async () => {
  await Promise.all(open.splice(0).map((db) => db.close()));
});

async function setup() {
  const db = await openDb("memory://");
  open.push(db);
  await migrate(db);
  const clock = { now: 1_800_000_000_000 };
  const stores = {
    books: new LocalMemoryStore(),
    users: new LocalMemoryStore(),
    auth_state: new LocalMemoryStore(),
    book_access: new LocalMemoryStore(),
    server_keys: new LocalMemoryStore(),
    public_keys: new LocalMemoryStore(),
  };
  const config = parseServerConfig({
    PUBLIC_URL: ISSUER,
    CORS_ORIGINS: WEB_ORIGIN,
    WEBAUTHN_RP_ID: RP_ID,
    STORAGE_ENGINE: "local-memory",
  });
  const api = await openApiApp({
    config,
    db,
    stores,
    aiRunner: createDisabledRunner(),
    now: () => clock.now,
  });
  return { api, db, stores, clock, config };
}

const fromWeb = { Origin: WEB_ORIGIN };

describe("openApiApp", () => {
  it("answers requests with every route, including the ones that need the admin database", async () => {
    const { api } = await setup();
    const jwks = await api.handle(new Request(`${ISSUER}/.well-known/jwks.json`));
    expect(jwks.status).toBe(200);
    expect(JwksAnswer.assert(await jwks.json()).keys).toHaveLength(1);
    const login = await api.handle(
      new Request(`${ISSUER}/auth/login/options`, {
        method: "POST",
        headers: { "content-type": "application/json", ...fromWeb },
        body: "{}",
      }),
    );
    expect(login.status).toBe(200);
    // 401, not 404: `/server-user` is mounted, so the admin database is wired
    expect((await api.handle(new Request(`${ISSUER}/server-user`))).status).toBe(401);
    expect((await api.handle(new Request(`${ISSUER}/books/x/access`))).status).toBe(401);
  });

  it("publishes its public keys, so the edge can check what it signs and nothing else", async () => {
    const { api, stores, clock } = await setup();
    const ada = await signUp({ app: api.app.listener }, testUser("ada", "Ada"), "ada");

    // The edge has the public store and no seeds
    const keys = createVerifyKeyReader(stores.public_keys, { now: () => clock.now });
    const edge = createSyncApp({
      issuer: ISSUER,
      corsOrigins: [WEB_ORIGIN],
      stores,
      ring: () => keys.ring(),
      reloadRing: () => keys.reload(),
      now: () => clock.now,
    }).app;

    const doc = new Y.Doc();
    doc.getText("t").insert(0, "soup");
    const sync = await edge.request("/sync", {
      method: "POST",
      headers: {
        Cookie: ada.cookie,
        ...fromWeb,
        "content-type": "application/json",
      },
      body: JSON.stringify({ book_id: "notes", update: b64(Y.encodeStateAsUpdate(doc)) }),
    });
    expect(sync.status).toBe(200);
    expect(
      await syncBook({ app: api.app.listener }, ada, "notes")
        .expect(200)
        .then((r) => r.body.role),
    ).toBe("owner");

    // The access list is the function's: it names the members and says who has Server AI
    const access = await api.handle(
      new Request(`${ISSUER}/books/notes/access`, {
        headers: { Cookie: ada.cookie, ...fromWeb },
      }),
    );
    expect(access.status).toBe(200);
    const body = type({
      members: type({ user_id: "string", name: "string", licensed: "boolean" }).array(),
    }).assert(await access.json());
    expect(body.members).toEqual([
      expect.objectContaining({ user_id: ada.user.user_id, name: "Ada", licensed: false }),
    ]);
  });

  it("loads the keys again before a request once they are old, rotating and publishing", async () => {
    const { api, clock, stores } = await setup();
    const kidsNow = async () =>
      JwksAnswer.assert(
        await (await api.handle(new Request(`${ISSUER}/.well-known/jwks.json`))).json(),
      ).keys.map((key) => key.kid);
    const [first] = await kidsNow();

    // Past TOKEN_KEY_ROTATION_DAYS (90) and the hour, while tokens the old key signed still live
    clock.now += 90 * DAY + 30 * 60 * 1000;
    const after = await kidsNow();
    expect(after).toHaveLength(2);
    expect(after).toContain(first);
    const published = await stores.public_keys.load("token-public-keys");
    expect(published).not.toBeNull();
    expect(new TextDecoder().decode(published ?? new Uint8Array())).toContain(first ?? "");
  });
});

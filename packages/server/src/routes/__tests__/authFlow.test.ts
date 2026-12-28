import {
  appendAccountEntries,
  Passkey,
  getSyncFailures,
  readUserAccount,
  testDevice,
  testUser,
  Username,
} from "@recipe-book/shared";
import request from "supertest";
import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { MAX_BODY_BYTES } from "../../http/readBody.ts";
import { createOAuthRoutes } from "../oauth.ts";
import {
  b64,
  CLIENT_ID,
  cookiesFrom,
  createTestServer,
  join,
  login,
  pkce,
  redeem,
  testClient,
  WEB_ORIGIN,
  type TestClient,
  type TestServer,
} from "../../testing/testServer.ts";

/** Syncs the client's document with the server as the web app would, cookie-authenticated. */
function syncUser(server: TestServer, client: TestClient, cookie: string) {
  return request(server.app)
    .post("/users/sync")
    .set("Cookie", cookie)
    .set("Origin", WEB_ORIGIN)
    .send({ update: b64(Y.encodeStateAsUpdate(client.doc)) });
}

describe("joining a server", () => {
  it("registers the user with a passkey the device signed, then logs them in by cookie", async () => {
    const server = createTestServer();
    const client = testClient(testUser("ada", "Ada"), "ada");
    const { code, verifier, passkey } = await join(server, client);

    expect(passkey).toMatchObject({
      rp_id: "app.example.com",
      algorithm: -7,
      name: "Test passkey",
    });
    const account = await server.auth.users.loadAccount(client.user.user_id);
    expect(account?.passkeys.map((p) => p.credential_id)).toEqual([passkey.credential_id]);
    expect(await server.auth.users.usernameOwner("ada")).toBe(client.user.user_id);

    const cookie = await redeem(server, code, verifier);
    expect(cookie).toMatch(/chefe_at\.0=.*chefe_at\.1=/);
    const me = await request(server.app).get("/users/me").set("Cookie", cookie).expect(200);
    expect(me.body).toEqual({ user_id: client.user.user_id, name: "Ada", username: "ada" });
  });

  it("sets HttpOnly, Secure, SameSite cookies and keeps the refresh cookie to /oauth", async () => {
    const server = createTestServer();
    const client = testClient(testUser("ada", "Ada"), "ada");
    const { code, verifier } = await join(server, client);
    const res = await request(server.app)
      .post("/oauth/token")
      .send({
        grant_type: "authorization_code",
        code,
        code_verifier: verifier,
        client_id: CLIENT_ID,
        delivery: "cookie",
      })
      .expect(200);
    const raw = res.headers["set-cookie"];
    const setCookies: string[] = Array.isArray(raw) ? raw : [];
    const access = setCookies.filter(
      (c) => c.startsWith("chefe_at.0=") || c.startsWith("chefe_at.1="),
    );
    expect(access).toHaveLength(2);
    for (const c of access) expect(c).toMatch(/HttpOnly; Secure; SameSite=Lax/);
    const refresh = setCookies.find((c) => c.startsWith("chefe_rt="));
    expect(refresh).toMatch(/Max-Age=2592000; Path=\/oauth;/);
    expect(refresh).toMatch(/HttpOnly; Secure; SameSite=Lax$/);
    expect(res.body).toEqual({
      token_type: "Bearer",
      expires_in: 3600,
      scope: "sync",
      user_id: client.user.user_id,
    });
    expect(res.headers["cache-control"]).toBe("no-store");
  });

  it("returns the tokens in the body for clients that are not browsers", async () => {
    const server = createTestServer();
    const client = testClient(testUser("ada", "Ada"), "ada");
    const { code, verifier } = await join(server, client);
    const res = await request(server.app)
      .post("/oauth/token")
      .type("form")
      .send({
        grant_type: "authorization_code",
        code,
        code_verifier: verifier,
        client_id: CLIENT_ID,
      })
      .expect(200);
    expect(res.headers["set-cookie"]).toBeUndefined();
    await request(server.app)
      .get("/users/me")
      .set("Authorization", `Bearer ${res.body.access_token}`)
      .expect(200);
  });

  it("refuses a user document that does not link this server or has no username", async () => {
    const server = createTestServer();
    const user = testUser("ada", "Ada");
    const { challenge } = pkce();
    const doc = new Y.Doc();
    appendAccountEntries(doc, [user.genesis]);
    for (const [state, message] of [
      [doc, "Choose a username first."],
      [
        (() => {
          const d = new Y.Doc();
          appendAccountEntries(d, [
            user.genesis,
            user.sign({ change_type: "set_username", username: Username.type.assert("ada") }),
          ]);
          return d;
        })(),
        "The account does not link https://sync.example.com.",
      ],
    ] as const) {
      const res = await request(server.app)
        .post("/auth/register/options")
        .send({
          user_id: user.user_id,
          user_doc: b64(Y.encodeStateAsUpdate(state)),
          client_id: CLIENT_ID,
          code_challenge: challenge,
          code_challenge_method: "S256",
        });
      expect(res.status).toBe(400);
      expect(res.body.error).toBe(message);
    }
  });

  it("refuses a username another user holds on this server", async () => {
    const server = createTestServer();
    await join(server, testClient(testUser("ada", "Ada"), "chef"));
    const bob = testClient(testUser("bob", "Bob"), "chef");
    const { challenge } = pkce();
    const res = await request(server.app)
      .post("/auth/register/options")
      .send({
        user_id: bob.user.user_id,
        user_doc: b64(Y.encodeStateAsUpdate(bob.doc)),
        client_id: CLIENT_ID,
        code_challenge: challenge,
        code_challenge_method: "S256",
      });
    expect(res.status).toBe(409);
    expect(res.body.error).toBe('The username "chef" is taken on this server.');
  });

  it("refuses to register over an existing user without their login", async () => {
    const server = createTestServer();
    const client = testClient(testUser("ada", "Ada"), "ada");
    await join(server, client);
    const { challenge } = pkce();
    const res = await request(server.app)
      .post("/auth/register/options")
      .send({
        user_id: client.user.user_id,
        user_doc: b64(Y.encodeStateAsUpdate(client.doc)),
        client_id: CLIENT_ID,
        code_challenge: challenge,
        code_challenge_method: "S256",
      });
    expect(res.status).toBe(409);
    expect(res.body).toEqual({
      error: "This user is already on this server. Log in to add a passkey.",
      code: "user_exists",
    });
  });

  it("refuses a registration response for another challenge or origin", async () => {
    const server = createTestServer();
    const client = testClient(testUser("ada", "Ada"), "ada");
    const { challenge } = pkce();
    const options = await request(server.app)
      .post("/auth/register/options")
      .send({
        user_id: client.user.user_id,
        user_doc: b64(Y.encodeStateAsUpdate(client.doc)),
        client_id: CLIENT_ID,
        code_challenge: challenge,
        code_challenge_method: "S256",
      })
      .expect(200);
    const res = await request(server.app)
      .post("/auth/register/verify")
      .send({
        registration_id: options.body.registration_id,
        response: client.authenticator.register(options.body.options, "https://evil.example"),
      });
    expect(res.status).toBe(401);
    // A failed verification ends the registration.
    await request(server.app)
      .post("/auth/register/verify")
      .send({
        registration_id: options.body.registration_id,
        response: client.authenticator.register(options.body.options),
      })
      .expect(400);
  });

  // Verifying puts the registration back, which restarts its five minutes.
  it.each([
    ["within five minutes of verifying", 4 * 60_000, 200],
    ["five minutes after verifying", 5 * 60_000, 400],
  ])("completes a registration verified at the last moment %s", async (_, delay, status) => {
    const server = createTestServer();
    const client = testClient(testUser("ada", "Ada"), "ada");
    const { challenge } = pkce();
    const options = await request(server.app)
      .post("/auth/register/options")
      .send({
        user_id: client.user.user_id,
        user_doc: b64(Y.encodeStateAsUpdate(client.doc)),
        client_id: CLIENT_ID,
        code_challenge: challenge,
        code_challenge_method: "S256",
      })
      .expect(200);
    const registration_id = options.body.registration_id;
    server.clock.now += 5 * 60_000 - 1;
    const response = client.authenticator.register(options.body.options);
    const verify = await request(server.app)
      .post("/auth/register/verify")
      .send({ registration_id, response })
      .expect(200);
    // Once verified, it cannot be verified again.
    await request(server.app)
      .post("/auth/register/verify")
      .send({ registration_id, response })
      .expect(400);

    server.clock.now += delay;
    const before = Y.encodeStateVector(client.doc);
    const passkey = Passkey.type.assert(verify.body.passkey);
    appendAccountEntries(client.doc, [client.user.sign({ change_type: "add_passkey", passkey })]);
    await request(server.app)
      .post("/auth/register/complete")
      .send({ registration_id, user_doc_update: b64(Y.encodeStateAsUpdate(client.doc, before)) })
      .expect(status);
  });

  it("refuses to complete unless the device signed the verified passkey into the account", async () => {
    const server = createTestServer();
    const client = testClient(testUser("ada", "Ada"), "ada");
    const { challenge } = pkce();
    const options = await request(server.app)
      .post("/auth/register/options")
      .send({
        user_id: client.user.user_id,
        user_doc: b64(Y.encodeStateAsUpdate(client.doc)),
        client_id: CLIENT_ID,
        code_challenge: challenge,
        code_challenge_method: "S256",
      })
      .expect(200);
    await request(server.app)
      .post("/auth/register/verify")
      .send({
        registration_id: options.body.registration_id,
        response: client.authenticator.register(options.body.options),
      })
      .expect(200);
    const before = Y.encodeStateVector(client.doc);
    appendAccountEntries(client.doc, [
      client.user.sign({ change_type: "rename_user", name: "Not a passkey" }),
    ]);
    const res = await request(server.app)
      .post("/auth/register/complete")
      .send({
        registration_id: options.body.registration_id,
        user_doc_update: b64(Y.encodeStateAsUpdate(client.doc, before)),
      });
    expect(res.status).toBe(400);
    expect(res.body.error).toBe("The update does not add the verified passkey to the account.");
    expect(await server.auth.users.loadState(client.user.user_id)).toBeNull();
  });
});

describe("the token endpoint", () => {
  it("spends a code once", async () => {
    const server = createTestServer();
    const { code, verifier } = await join(server, testClient(testUser("ada", "Ada"), "ada"));
    await redeem(server, code, verifier);
    const again = await request(server.app).post("/oauth/token").send({
      grant_type: "authorization_code",
      code,
      code_verifier: verifier,
      client_id: CLIENT_ID,
    });
    expect(again.status).toBe(400);
    expect(again.body.error).toBe("invalid_grant");
  });

  it("refuses a code with the wrong PKCE verifier or client", async () => {
    const server = createTestServer();
    const first = await join(server, testClient(testUser("ada", "Ada"), "ada"));
    const wrongVerifier = await request(server.app).post("/oauth/token").send({
      grant_type: "authorization_code",
      code: first.code,
      code_verifier: pkce().verifier,
      client_id: CLIENT_ID,
    });
    expect(wrongVerifier.body.error).toBe("invalid_grant");
    const wrongClient = await request(server.app).post("/oauth/token").send({
      grant_type: "authorization_code",
      code: "x",
      code_verifier: first.verifier,
      client_id: "other",
    });
    expect(wrongClient.status).toBe(401);
    expect(wrongClient.body.error).toBe("invalid_client");
  });

  it("refreshes from the refresh cookie, replacing it", async () => {
    const server = createTestServer();
    const { code, verifier } = await join(server, testClient(testUser("ada", "Ada"), "ada"));
    const cookie = await redeem(server, code, verifier);
    const refreshed = await request(server.app)
      .post("/oauth/token")
      .set("Cookie", cookie)
      .send({ grant_type: "refresh_token", client_id: CLIENT_ID, delivery: "cookie" })
      .expect(200);
    const next = cookiesFrom(refreshed);
    expect(next).toMatch(/chefe_rt=/);
    // The old refresh token is spent.
    const reused = await request(server.app)
      .post("/oauth/token")
      .set("Cookie", cookie)
      .send({ grant_type: "refresh_token", client_id: CLIENT_ID });
    expect(reused.body.error).toBe("invalid_grant");
  });

  it("logs out: revokes the refresh token and clears the cookies", async () => {
    const server = createTestServer();
    const { code, verifier } = await join(server, testClient(testUser("ada", "Ada"), "ada"));
    const cookie = await redeem(server, code, verifier);
    const out = await request(server.app).post("/oauth/logout").set("Cookie", cookie).expect(204);
    expect(cookiesFrom(out)).toBe("");
    const refresh = await request(server.app)
      .post("/oauth/token")
      .set("Cookie", cookie)
      .send({ grant_type: "refresh_token", client_id: CLIENT_ID });
    expect(refresh.body.error).toBe("invalid_grant");
  });
});

describe("logging in", () => {
  it("logs in with the passkey, by username or by discovery", async () => {
    const server = createTestServer();
    const client = testClient(testUser("ada", "Ada"), "ada");
    await join(server, client);
    for (const username of ["ada", "ADA", undefined]) {
      const { code, verifier } = await login(server, client, username);
      const cookie = await redeem(server, code, verifier);
      await request(server.app).get("/users/me").set("Cookie", cookie).expect(200);
    }
  });

  it.each([
    ["a passkey from before each server had its own user handle", "ada", 200],
    ["another user's handle", "bob", 401],
  ])("checks the user handle of %s", async (_, handleOf, status) => {
    const server = createTestServer();
    const client = testClient(testUser("ada", "Ada"), "ada");
    await join(server, client);
    const handle = Buffer.from(testUser(handleOf, handleOf).user_id).toString("base64url");
    const options = await request(server.app).post("/auth/login/options").send({}).expect(200);
    await request(server.app)
      .post("/auth/login/verify")
      .send({
        login_id: options.body.login_id,
        response: client.authenticator.authenticate(options.body.options, handle),
        client_id: CLIENT_ID,
        code_challenge: pkce().challenge,
        code_challenge_method: "S256",
      })
      .expect(status);
  });

  it("answers an unknown username like no username at all", async () => {
    const server = createTestServer();
    const res = await request(server.app)
      .post("/auth/login/options")
      .send({ username: "nobody" })
      .expect(200);
    expect(res.body.options.allowCredentials).toEqual([]);
  });

  it("refuses a passkey that is not registered", async () => {
    const server = createTestServer();
    const stranger = testClient(testUser("eve", "Eve"), "eve");
    const options = await request(server.app).post("/auth/login/options").send({}).expect(200);
    const { challenge } = pkce();
    const res = await request(server.app)
      .post("/auth/login/verify")
      .send({
        login_id: options.body.login_id,
        response: stranger.authenticator.authenticate(options.body.options),
        client_id: CLIENT_ID,
        code_challenge: challenge,
        code_challenge_method: "S256",
      });
    expect(res.status).toBe(401);
  });

  it("refuses an assertion for another challenge, and spends the login either way", async () => {
    const server = createTestServer();
    const client = testClient(testUser("ada", "Ada"), "ada");
    await join(server, client);
    const options = await request(server.app).post("/auth/login/options").send({}).expect(200);
    const { challenge } = pkce();
    const body = (response: unknown) => ({
      login_id: options.body.login_id,
      response,
      client_id: CLIENT_ID,
      code_challenge: challenge,
      code_challenge_method: "S256",
    });
    await request(server.app)
      .post("/auth/login/verify")
      .send(body(client.authenticator.authenticate({ challenge: "b3RoZXI" })))
      .expect(401);
    await request(server.app)
      .post("/auth/login/verify")
      .send(body(client.authenticator.authenticate(options.body.options)))
      .expect(401);
  });

  it("refuses a passkey once the account no longer lists it", async () => {
    const server = createTestServer();
    const client = testClient(testUser("ada", "Ada"), "ada");
    const { code, verifier, passkey } = await join(server, client);
    const cookie = await redeem(server, code, verifier);
    appendAccountEntries(client.doc, [
      client.user.sign({ change_type: "remove_passkey", credential_id: passkey.credential_id }),
    ]);
    await syncUser(server, client, cookie).expect(200);
    const options = await request(server.app).post("/auth/login/options").send({}).expect(200);
    const { challenge } = pkce();
    await request(server.app)
      .post("/auth/login/verify")
      .send({
        login_id: options.body.login_id,
        response: client.authenticator.authenticate(options.body.options),
        client_id: CLIENT_ID,
        code_challenge: challenge,
        code_challenge_method: "S256",
      })
      .expect(401);
  });
});

describe("syncing the user document", () => {
  it("accepts signed changes and returns the server's copy", async () => {
    const server = createTestServer();
    const client = testClient(testUser("ada", "Ada"), "ada");
    const { code, verifier } = await join(server, client);
    const cookie = await redeem(server, code, verifier);
    appendAccountEntries(client.doc, [
      client.user.sign({ change_type: "rename_user", name: "Ada L." }),
    ]);
    const res = await syncUser(server, client, cookie).expect(200);
    const copy = new Y.Doc();
    Y.applyUpdate(copy, Buffer.from(res.body.update, "base64"));
    expect(readUserAccount(copy, client.user.user_id)?.name).toBe("Ada L.");
  });

  it("refuses a change no device of the user signed", async () => {
    const server = createTestServer();
    const client = testClient(testUser("ada", "Ada"), "ada");
    const { code, verifier } = await join(server, client);
    const cookie = await redeem(server, code, verifier);
    appendAccountEntries(client.doc, [
      client.user.sign({ change_type: "rename_user", name: "Mallory" }, testDevice("evil", 9)),
    ]);
    const res = await syncUser(server, client, cookie);
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/is not on the account/);
    expect((await server.auth.users.loadAccount(client.user.user_id))?.name).toBe("Ada");
  });

  it("records a sync failure when the new username is taken here, keeping the old one", async () => {
    const server = createTestServer();
    await join(server, testClient(testUser("bob", "Bob"), "chef"));
    const client = testClient(testUser("ada", "Ada"), "ada");
    const { code, verifier } = await join(server, client);
    const cookie = await redeem(server, code, verifier);
    appendAccountEntries(client.doc, [
      client.user.sign({ change_type: "set_username", username: Username.type.assert("chef") }),
    ]);
    const res = await syncUser(server, client, cookie).expect(200);
    const copy = new Y.Doc();
    Y.applyUpdate(copy, Buffer.from(res.body.update, "base64"));
    expect(getSyncFailures(copy).map((f) => f.message)).toEqual([
      'The username "chef" is taken on https://sync.example.com.',
    ]);
    expect(await server.auth.users.usernameOwner("ada")).toBe(client.user.user_id);
    const me = await request(server.app).get("/users/me").set("Cookie", cookie).expect(200);
    expect(me.body.username).toBeNull();
  });

  it("moves the reservation when the new username is free", async () => {
    const server = createTestServer();
    const client = testClient(testUser("ada", "Ada"), "ada");
    const { code, verifier } = await join(server, client);
    const cookie = await redeem(server, code, verifier);
    appendAccountEntries(client.doc, [
      client.user.sign({ change_type: "set_username", username: Username.type.assert("ada.l") }),
    ]);
    await syncUser(server, client, cookie).expect(200);
    expect(await server.auth.users.usernameOwner("ada.l")).toBe(client.user.user_id);
    expect(await server.auth.users.usernameOwner("ada")).toBeUndefined();
  });

  it("requires a token, and a cookie-authenticated change must come from the web app", async () => {
    const server = createTestServer();
    const client = testClient(testUser("ada", "Ada"), "ada");
    const { code, verifier } = await join(server, client);
    const cookie = await redeem(server, code, verifier);
    await request(server.app).post("/users/sync").send({}).expect(401);
    await request(server.app)
      .post("/users/sync")
      .set("Cookie", cookie)
      .set("Origin", "https://evil.example")
      .send({})
      .expect(403);
    await request(server.app).post("/users/sync").set("Cookie", cookie).send({}).expect(403);
    await request(server.app).get("/users/me").set("Cookie", "chefe_at.0=forged").expect(401);
  });

  it("stops accepting a token once it expires", async () => {
    const server = createTestServer();
    const { code, verifier } = await join(server, testClient(testUser("ada", "Ada"), "ada"));
    const cookie = await redeem(server, code, verifier);
    await request(server.app).get("/users/me").set("Cookie", cookie).expect(200);
    server.clock.now += 3600_000 + 120_000;
    const res = await request(server.app).get("/users/me").set("Cookie", cookie).expect(401);
    expect(res.body.error).toBe("Invalid access token: token expired");
  });
});

describe("request bodies", () => {
  it("answers 400 with a JSON error for a body that is not JSON", async () => {
    const server = createTestServer();
    for (const path of ["/auth/login/options", "/auth/register/options", "/oauth/token"]) {
      const res = await request(server.app)
        .post(path)
        .set("Content-Type", "application/json")
        .send("{oops")
        .expect(400);
      expect(JSON.stringify(res.body)).toContain("not valid JSON");
    }
  });

  it("answers an OAuth error for a token request with no body", async () => {
    const server = createTestServer();
    const res = await request(server.app).post("/oauth/token").expect(400);
    expect(res.body.error).toBe("invalid_request");
    expect(res.headers["cache-control"]).toBe("no-store");
  });

  it("offers login options to a request with no body", async () => {
    const server = createTestServer();
    const res = await request(server.app).post("/auth/login/options").expect(200);
    expect(res.body.login_id).toBeTruthy();
  });

  it("logs out a request with no body, clearing the cookies", async () => {
    const server = createTestServer();
    const res = await request(server.app).post("/oauth/logout").expect(204);
    const raw = res.headers["set-cookie"];
    const cleared: string[] = Array.isArray(raw) ? raw : [];
    expect(cleared.some((c) => c.startsWith("chefe_rt=;"))).toBe(true);
  });

  // Asked of the router itself: over a socket, an upload answered early can fail to be written.
  it.each([
    ["is not valid JSON", "{", 400],
    ["is over the limit", `"${"x".repeat(MAX_BODY_BYTES)}"`, 413],
  ])("refuses a logout whose body %s, keeping the cookies", async (_, body, status) => {
    const routes = createOAuthRoutes(createTestServer().auth);
    const res = await routes.request("/logout", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body,
    });
    expect(res.status).toBe(status);
    expect(await res.json()).toMatchObject({ error: "invalid_request" });
    expect(res.headers.getSetCookie()).toEqual([]);
  });

  it("lets the web app's origin read the answers, with its cookies", async () => {
    const server = createTestServer();
    const res = await request(server.app)
      .post("/auth/login/options")
      .set("Origin", WEB_ORIGIN)
      .expect(200);
    expect(res.headers["access-control-allow-origin"]).toBe(WEB_ORIGIN);
    expect(res.headers["access-control-allow-credentials"]).toBe("true");
  });
});

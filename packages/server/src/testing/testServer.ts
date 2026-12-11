import { randomBytes } from "node:crypto";
import {
  appendAccountEntries,
  ServerUrl,
  testUserDoc,
  Username,
  Passkey,
  type TestUser,
} from "@recipe-book/shared";
import { type } from "arktype";
import type { Express } from "express";
import request, { type Response } from "supertest";
import * as Y from "yjs";
import { createDisabledRunner } from "../ai/aiRunner.ts";
import { createApp } from "../app.ts";
import { pkceChallenge } from "../auth/oauth.ts";
import type { AuthServices } from "../auth/services.ts";
import { SigningKeyRing } from "../auth/signingKeys.ts";
import { parseServerConfig } from "../config.ts";
import { LocalMemoryStore } from "../storage/localMemory.ts";
import { SoftAuthenticator } from "./softAuthenticator.ts";

export const ISSUER = ServerUrl.type.assert("https://sync.example.com");
export const WEB_ORIGIN = "https://app.example.com";
export const RP_ID = "app.example.com";
export const CLIENT_ID = "chefe-web";

const Text = type("string > 0");

export type TestServer = {
  app: Express;
  auth: AuthServices;
  ring: SigningKeyRing;
  stores: { books: LocalMemoryStore; users: LocalMemoryStore; auth_state: LocalMemoryStore };
  clock: { now: number };
};

export function createTestServer(env: Record<string, string> = {}): TestServer {
  const config = parseServerConfig({
    PUBLIC_URL: ISSUER,
    CORS_ORIGINS: WEB_ORIGIN,
    WEBAUTHN_RP_ID: RP_ID,
    STORAGE_ENGINE: "local-memory",
    ...env,
  });
  const clock = { now: 1_800_000_000_000 };
  const ring = SigningKeyRing.generate(clock.now);
  const stores = {
    books: new LocalMemoryStore(),
    users: new LocalMemoryStore(),
    auth_state: new LocalMemoryStore(),
  };
  const { app, auth } = createApp({
    config,
    stores,
    ring: () => ring,
    aiRunner: createDisabledRunner(),
    now: () => clock.now,
  });
  return { app, auth, ring, stores, clock };
}

export function pkce(): { verifier: string; challenge: string } {
  const verifier = randomBytes(32).toString("base64url");
  return { verifier, challenge: pkceChallenge(verifier) };
}

export function b64(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString("base64");
}

/** The `Cookie` header a browser would send back after `res` (name=value of each set cookie). */
export function cookiesFrom(res: Response): string {
  const raw = res.headers["set-cookie"];
  const list = Array.isArray(raw) ? raw : raw === undefined ? [] : [raw];
  return list
    .map((c: string) => c.split(";")[0] ?? "")
    .filter((pair) => !/=$/.test(pair))
    .join("; ");
}

/** A user on a device: their signed document and the device's passkey for the web app. */
export type TestClient = {
  user: TestUser;
  doc: Y.Doc;
  authenticator: SoftAuthenticator;
};

/** A device user ready to join: their document has a username and links the test server. */
export function testClient(user: TestUser, username: string): TestClient {
  const doc = testUserDoc(user, [
    user.sign({ change_type: "set_username", username: Username.type.assert(username) }),
    user.sign({ change_type: "link_server", server: ISSUER }),
  ]);
  return { user, doc, authenticator: new SoftAuthenticator(RP_ID, WEB_ORIGIN) };
}

export type JoinResult = { code: string; verifier: string; passkey: Passkey };

/** Runs the three join requests as the web app would, expecting each to succeed. */
export async function join(server: TestServer, client: TestClient): Promise<JoinResult> {
  const { verifier, challenge } = pkce();
  const sent = Y.encodeStateAsUpdate(client.doc);
  const options = await request(server.app)
    .post("/auth/register/options")
    .send({
      user_id: client.user.user_id,
      user_doc: b64(sent),
      client_id: CLIENT_ID,
      code_challenge: challenge,
      code_challenge_method: "S256",
    })
    .expect(200);
  const verify = await request(server.app)
    .post("/auth/register/verify")
    .send({
      registration_id: options.body.registration_id,
      response: client.authenticator.register(options.body.options),
      passkey_name: "Test passkey",
    })
    .expect(200);
  const passkey = Passkey.type.assert(verify.body.passkey);
  const before = Y.encodeStateVector(client.doc);
  appendAccountEntries(client.doc, [client.user.sign({ change_type: "add_passkey", passkey })]);
  const complete = await request(server.app)
    .post("/auth/register/complete")
    .send({
      registration_id: options.body.registration_id,
      user_doc_update: b64(Y.encodeStateAsUpdate(client.doc, before)),
    })
    .expect(200);
  return { code: Text.assert(complete.body.code), verifier, passkey };
}

/** Exchanges a code for tokens delivered as cookies, returning the `Cookie` header to send. */
export async function redeem(server: TestServer, code: string, verifier: string): Promise<string> {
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
  return cookiesFrom(res);
}

/** Logs in with the client's passkey, returning a code and its verifier. */
export async function login(
  server: TestServer,
  client: TestClient,
  username?: string,
): Promise<{ code: string; verifier: string }> {
  const { verifier, challenge } = pkce();
  const options = await request(server.app)
    .post("/auth/login/options")
    .send(username === undefined ? {} : { username })
    .expect(200);
  const res = await request(server.app)
    .post("/auth/login/verify")
    .send({
      login_id: options.body.login_id,
      response: client.authenticator.authenticate(options.body.options),
      client_id: CLIENT_ID,
      code_challenge: challenge,
      code_challenge_method: "S256",
    })
    .expect(200);
  return { code: Text.assert(res.body.code), verifier };
}

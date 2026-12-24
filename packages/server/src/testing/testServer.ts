import type { Coordination } from "../coordination/coordination.ts";
import { randomBytes } from "node:crypto";
import {
  type BookUserDirectory,
  type ContactDelivery,
  type ContactMessage,
  type Db,
  migrate,
  openDb,
} from "@recipe-book/admin";
import {
  appendAccountEntries,
  ServerUrl,
  testUserDoc,
  Username,
  Passkey,
  type TestUser,
  type RecipeExtractor,
} from "@recipe-book/shared";
import { type } from "arktype";
import type { RequestListener } from "node:http";
import request, { type Response } from "supertest";
import * as Y from "yjs";
import type { AiJobRegistry } from "../ai/aiJobs.ts";
import { type AiRunner, createDisabledRunner } from "@recipe-book/ai";
import { createApp } from "../app.ts";
import { pkceChallenge } from "../auth/oauth.ts";
import type { AuthServices } from "../auth/services.ts";
import type { BookService } from "../books/bookService.ts";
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
  /** The whole server as a Node request listener, which `supertest` drives. */
  app: RequestListener;
  /** The same server as a web-standard `fetch`, which a client under test can be given. */
  fetch: (request: globalThis.Request) => globalThis.Response | Promise<globalThis.Response>;
  auth: AuthServices;
  ring: SigningKeyRing;
  books: BookService;
  /** What the admin console reads book users through. */
  directory: BookUserDirectory;
  /** The AI jobs with a step running; the admin console stops them through it. */
  aiJobs: AiJobRegistry;
  stores: {
    books: LocalMemoryStore;
    users: LocalMemoryStore;
    auth_state: LocalMemoryStore;
    book_access: LocalMemoryStore;
  };
  clock: { now: number };
};

/**
 * The whole server on in-memory stores, with a clock tests move by hand. Pass `adminDb` (a migrated
 * memory database, see `createAdminTestServer`) to record book users and serve `/server-user`.
 */
export function createTestServer(
  env: Record<string, string> = {},
  options: {
    adminDb?: Db;
    contactDelivery?: ContactDelivery;
    aiRunner?: AiRunner;
    recipeExtractor?: RecipeExtractor;
    /** Shared state for several instances; memory (this server alone) when absent. */
    coordination?: Coordination;
    nudgeFetch?: typeof fetch;
  } = {},
): TestServer {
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
    book_access: new LocalMemoryStore(),
  };
  const { app, listener, auth, books, directory, aiJobs } = createApp({
    config,
    stores,
    ring: () => ring,
    aiRunner: createDisabledRunner(),
    now: () => clock.now,
    ...options,
  });
  return { app: listener, fetch: app.fetch, auth, books, directory, aiJobs, ring, stores, clock };
}

/**
 * A test server with a migrated in-memory admin database. Close the database when done. The
 * verification codes it sends land in `outbox`.
 */
export async function createAdminTestServer(
  env: Record<string, string> = {},
  options: { aiRunner?: AiRunner; nudgeFetch?: typeof fetch } = {},
): Promise<TestServer & { adminDb: Db; outbox: ContactMessage[] }> {
  const adminDb = await openDb("memory://");
  await migrate(adminDb);
  const outbox: ContactMessage[] = [];
  const contactDelivery: ContactDelivery = {
    send: async (message) => {
      outbox.push(message);
    },
  };
  return {
    ...createTestServer(env, { adminDb, contactDelivery, ...options }),
    adminDb,
    outbox,
  };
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
export async function join(
  server: Pick<TestServer, "app">,
  client: TestClient,
): Promise<JoinResult> {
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
export async function redeem(
  server: Pick<TestServer, "app">,
  code: string,
  verifier: string,
): Promise<string> {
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
  server: Pick<TestServer, "app">,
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

/** A user who has joined the server and holds a cookie for it. */
export type SignedIn = TestClient & { cookie: string };

/** Creates a user, joins the server and logs them in, returning the `Cookie` header to send. */
export async function signUp(
  server: Pick<TestServer, "app">,
  user: TestUser,
  username: string,
): Promise<SignedIn> {
  const client = testClient(user, username);
  const { code, verifier } = await join(server, client);
  return { ...client, cookie: await redeem(server, code, verifier) };
}

/** A cookie-authenticated request from the web app's origin. */
export function asUser(
  server: Pick<TestServer, "app">,
  who: { cookie: string },
  method: "get" | "post" | "put" | "delete",
  path: string,
) {
  return request(server.app)[method](path).set("Cookie", who.cookie).set("Origin", WEB_ORIGIN);
}

/** Syncs a book as `who`, sending `doc`'s whole state (or nothing). */
export function syncBook(
  server: Pick<TestServer, "app">,
  who: { cookie: string },
  bookId: string,
  doc?: Y.Doc,
) {
  return asUser(server, who, "post", "/sync").send({
    book_id: bookId,
    ...(doc !== undefined ? { update: b64(Y.encodeStateAsUpdate(doc)) } : {}),
  });
}

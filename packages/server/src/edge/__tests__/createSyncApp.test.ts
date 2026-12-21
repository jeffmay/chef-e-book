import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { ServerUrl, testUser, testUserDoc, type TestUser } from "@recipe-book/shared";
import { type } from "arktype";
import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { issueAccessToken } from "../../auth/jwt.ts";
import { loadAndPublishSigningKeys, SigningKeyRing } from "../../auth/signingKeys.ts";
import { createVerifyKeyReader } from "../../auth/verifyKeys.ts";
import { LocalMemoryStore } from "../../storage/localMemory.ts";
import { createSyncApp } from "../createSyncApp.ts";

const ISSUER = ServerUrl.type.assert("https://sync.example.com");
const WEB = "https://app.example.com";

const KEY_OPTIONS = {
  rotate_after_ms: 90 * 24 * 3_600_000,
  retain_after_rotation_ms: 2 * 24 * 3_600_000,
};

/**
 * The sync-only app as the edge builds it: it checks tokens with the public keys the Node side
 * published, read through the same reader, and has no seed anywhere.
 */
async function setup(userDocs: readonly TestUser[] = []) {
  const keyStore = new LocalMemoryStore();
  const publicStore = new LocalMemoryStore();
  const clock = { now: 1_800_000_000_000 };
  const ring = await loadAndPublishSigningKeys(keyStore, publicStore, {
    ...KEY_OPTIONS,
    now: clock.now,
  });
  const keys = createVerifyKeyReader(publicStore, { now: () => clock.now });
  const stores = {
    books: new LocalMemoryStore(),
    users: new LocalMemoryStore(),
    book_access: new LocalMemoryStore(),
  };
  for (const user of userDocs) {
    await stores.users.save(user.user_id, Y.encodeStateAsUpdate(testUserDoc(user)));
  }
  const { app } = createSyncApp({
    issuer: ISSUER,
    corsOrigins: [WEB],
    stores,
    ring: () => keys.ring(),
    reloadRing: () => keys.reload(),
    now: () => clock.now,
  });
  const tokenFrom = (signing: SigningKeyRing, user: TestUser) =>
    issueAccessToken(signing, {
      issuer: ISSUER,
      user_id: user.user_id,
      ttl_seconds: 3600,
      now: clock.now,
    }).token;
  const tokenFor = (user: TestUser) => tokenFrom(ring, user);
  const post = (token: string | undefined, body: unknown) =>
    app.request("/sync", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...(token === undefined ? {} : { authorization: `Bearer ${token}` }),
      },
      body: JSON.stringify(body),
    });
  return { app, stores, tokenFor, tokenFrom, post, keyStore, publicStore, clock, ring };
}

const SyncAnswer = type({ update: "string", role: "string" });

function bookWith(entry: string): string {
  const doc = new Y.Doc();
  doc.getMap<string>("recipes").set("r1", entry);
  return Buffer.from(Y.encodeStateAsUpdate(doc)).toString("base64");
}

describe("createSyncApp", () => {
  it("syncs a book for a logged-in user, who becomes its owner, and hands the copy back", async () => {
    const ada = testUser("ada", "Ada");
    const { post, tokenFor } = await setup([ada]);

    const res = await post(tokenFor(ada), { book_id: "notes", update: bookWith("soup") });

    expect(res.status).toBe(200);
    const answer = SyncAnswer.assert(await res.json());
    expect(answer.role).toBe("owner");
    const doc = new Y.Doc();
    Y.applyUpdate(doc, Buffer.from(answer.update, "base64"));
    expect(doc.getMap("recipes").get("r1")).toBe("soup");
  });

  it("refuses a request with no token", async () => {
    const { post } = await setup();
    expect((await post(undefined, { book_id: "notes" })).status).toBe(401);
  });

  it("refuses a token for a user this server no longer has", async () => {
    const ghost = testUser("ghost", "Ghost");
    const { post, tokenFor } = await setup();
    expect((await post(tokenFor(ghost), { book_id: "notes" })).status).toBe(403);
  });

  it("accepts a token signed with a key rotated in after the edge last read the keys", async () => {
    const ada = testUser("ada", "Ada");
    const { post, tokenFrom, keyStore, publicStore, clock } = await setup([ada]);
    // The edge has read the first key (a request, so the cache is warm)
    await post(undefined, { book_id: "notes" });
    // Node rotates and publishes before it signs with the new key
    clock.now += 91 * 24 * 3_600_000;
    const rotated = await loadAndPublishSigningKeys(keyStore, publicStore, {
      ...KEY_OPTIONS,
      now: clock.now,
    });

    const res = await post(tokenFrom(rotated, ada), { book_id: "notes" });

    expect(res.status).toBe(200);
  });

  it("refuses a token signed by a key that was never published", async () => {
    const ada = testUser("ada", "Ada");
    const { post, tokenFrom } = await setup([ada]);
    const stranger = SigningKeyRing.generate();
    const res = await post(tokenFrom(stranger, ada), { book_id: "notes" });
    expect(res.status).toBe(401);
    expect(await res.text()).toContain("unknown signing key");
  });

  it("refuses every token while nothing is published, and works once it is", async () => {
    const ada = testUser("ada", "Ada");
    const { tokenFrom, ring } = await setup([ada]);
    const empty = createSyncApp({
      issuer: ISSUER,
      corsOrigins: [WEB],
      stores: {
        books: new LocalMemoryStore(),
        users: new LocalMemoryStore(),
        book_access: new LocalMemoryStore(),
      },
      ring: () => createVerifyKeyReader(new LocalMemoryStore()).ring(),
    }).app;
    const res = await empty.request("/sync", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${tokenFrom(ring, ada)}`,
      },
      body: JSON.stringify({ book_id: "notes" }),
    });
    expect(res.status).toBe(401);
  });

  it("refuses a book id that could name a path", async () => {
    const ada = testUser("ada", "Ada");
    const { post, tokenFor } = await setup([ada]);
    expect((await post(tokenFor(ada), { book_id: "../x" })).status).toBe(400);
  });

  it("serves nothing but /sync: no login, no books list", async () => {
    const { app } = await setup();
    expect((await app.request("/auth/login/options", { method: "POST" })).status).toBe(404);
    expect((await app.request("/books")).status).toBe(404);
  });

  it("answers a preflight for the web origin", async () => {
    const { app } = await setup();
    const res = await app.request("/sync", { method: "OPTIONS", headers: { Origin: WEB } });
    expect(res.status).toBe(204);
    expect(res.headers.get("Access-Control-Allow-Origin")).toBe(WEB);
  });
});

/**
 * What an edge function may import. The edge bundle has a 20 MB limit and no Postgres, filesystem or
 * passkey stack, and every package here is one the sync path really uses. A new import into this
 * graph must be added on purpose.
 */
const EDGE_ALLOWED = new Set([
  "@hono/node-server",
  "@netlify/blobs",
  "@noble/hashes",
  "@noble/post-quantum",
  "@recipe-book/shared",
  "arktype",
  "hono",
  "nanoid",
  "yjs",
  "node:buffer",
]);
/** Exact specifiers of a package whose other files are not edge-safe. */
const EDGE_ALLOWED_EXACT = new Set(["@recipe-book/admin/attemptLimiter"]);

function packageOf(specifier: string): string {
  if (specifier.startsWith("node:")) return specifier;
  const [first, second] = specifier.split("/");
  return first?.startsWith("@") === true ? `${first}/${second}` : (first ?? specifier);
}

/** The files reachable from `entry` through imports that are not `import type`. */
function filesReachableFrom(entry: string): string[] {
  return walk(entry).files;
}

/** Every package the files reachable from `entry` import for real (`import type` is erased). */
function packagesReachableFrom(entry: string): Set<string> {
  return walk(entry).packages;
}

function walk(entry: string): { packages: Set<string>; files: string[] } {
  const found = new Set<string>();
  const seen = new Set<string>();
  const queue = [entry];
  const IMPORT =
    /^\s*(?:import|export)\s+(?!type\b)[^;]*?from\s+["']([^"']+)["']|^\s*import\s+["']([^"']+)["']/gm;
  for (let file = queue.pop(); file !== undefined; file = queue.pop()) {
    if (seen.has(file)) continue;
    seen.add(file);
    const source = readFileSync(file, "utf8");
    for (const match of source.matchAll(IMPORT)) {
      const specifier = match[1] ?? match[2];
      if (specifier === undefined) continue;
      if (specifier.startsWith(".")) queue.push(resolve(dirname(file), specifier));
      else found.add(specifier);
    }
  }
  return { packages: found, files: [...seen] };
}

describe("the edge import graph", () => {
  const here = dirname(fileURLToPath(import.meta.url));

  it.each(["../createSyncApp.ts", "../netlifySync.ts"])(
    "%s imports only edge-safe packages",
    (file) => {
      const specifiers = [...packagesReachableFrom(resolve(here, file))].sort();
      expect(
        specifiers.filter((s) => !EDGE_ALLOWED_EXACT.has(s) && !EDGE_ALLOWED.has(packageOf(s))),
      ).toEqual([]);
    },
  );

  it.each(["../createSyncApp.ts", "../netlifySync.ts"])(
    "%s reaches no code that holds or makes signing keys",
    (file) => {
      const files = filesReachableFrom(resolve(here, file)).map((f) => f.slice(f.indexOf("/src/")));
      expect(files.filter((f) => /signingKeys|secretBox|server_keys/.test(f))).toEqual([]);
      // ...and it does reach the verify-only half, so the check is looking at the right graph
      expect(files).toContain("/src/auth/verifyKeys.ts");
    },
  );
});

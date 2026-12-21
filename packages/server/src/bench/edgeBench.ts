/**
 * Measurement spike for `docs/serverless-plan.md` PR 4: would `/sync` and token verification fit an
 * edge function's 50 ms of CPU per request? Run with `npm run bench:edge` (plain `node`).
 *
 * It drives the sync-only app (`createSyncApp`) through `app.fetch` on in-memory stores with books
 * of three sizes and a client that sends its whole copy, as the web app does. Times are of one
 * thread, so wall time and CPU time agree except while awaiting a store, which is in memory here
 * (on Netlify that wait is free; only the CPU between awaits counts).
 *
 * This runs under Node, on V8 like Deno, but it is NOT a measurement on Deno.
 */
import { Buffer } from "node:buffer";
import { performance } from "node:perf_hooks";
import { ml_dsa65 } from "@noble/post-quantum/ml-dsa.js";
import { randomBytes } from "@noble/hashes/utils.js";
import { ServerUrl, testUser, testUserDoc, toBase64 } from "@recipe-book/shared";
import * as Y from "yjs";
import { issueAccessToken, verifyJwt } from "../auth/jwt.ts";
import { SigningKeyRing } from "../auth/signingKeys.ts";
import { createSyncApp } from "../edge/createSyncApp.ts";
import { LocalMemoryStore } from "../storage/localMemory.ts";

const ISSUER = ServerUrl.type.assert("https://sync.example.com");
const WEB = "https://app.example.com";

type Size = { name: string; recipes: number; ingredients: number; versions: number };
const SIZES: readonly Size[] = [
  { name: "small", recipes: 20, ingredients: 150, versions: 1 },
  { name: "medium", recipes: 100, ingredients: 400, versions: 2 },
  { name: "large", recipes: 400, ingredients: 1000, versions: 2 },
  // Close to the 10 MB request body limit once it is base64
  { name: "huge", recipes: 900, ingredients: 2000, versions: 2 },
];

function stats(samples: readonly number[]): { p50: number; p95: number; max: number } {
  const sorted = [...samples].sort((a, b) => a - b);
  const at = (q: number) => sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))] ?? 0;
  return { p50: at(0.5), p95: at(0.95), max: sorted[sorted.length - 1] ?? 0 };
}

function fmt(ms: number): string {
  return ms.toFixed(ms < 10 ? 2 : 1).padStart(7);
}

function row(label: string, samples: readonly number[], extra = ""): void {
  const s = stats(samples);
  console.log(
    `${label.padEnd(44)} p50 ${fmt(s.p50)}  p95 ${fmt(s.p95)}  max ${fmt(s.max)} ms ${extra}`,
  );
}

function time(fn: () => void): number {
  const start = performance.now();
  fn();
  return performance.now() - start;
}

async function timeAsync(fn: () => Promise<unknown> | unknown): Promise<number> {
  const start = performance.now();
  await fn();
  return performance.now() - start;
}

/** A book shaped like the app's: whole JSON objects per id in several root maps. */
function buildBook(size: Size): Y.Doc {
  const doc = new Y.Doc();
  const ingredients = doc.getMap<string>("ingredients");
  const recipes = doc.getMap<string>("recipes");
  doc.transact(() => {
    for (let i = 0; i < size.ingredients; i++) {
      ingredients.set(
        `ing${i}`.padEnd(12, "-"),
        JSON.stringify({
          id: `ing${i}`,
          name: `Ingredient number ${i}`,
          name_key: `ingredient number ${i}`,
          default_measurement_value: { value: { n: 1, d: 2 }, unit: "cup" },
          labels: [`label${i % 12}`, `label${(i * 7) % 12}`],
          parent_id: i % 5 === 0 ? undefined : `ing${i - (i % 5)}`,
        }),
      );
    }
    for (let r = 0; r < size.recipes; r++) {
      const versions = Array.from({ length: size.versions }, (_, v) => ({
        id: `ver${r}-${v}`,
        recipe_id: `rec${r}`,
        description: `Version ${v}`,
        created_at: 1_700_000_000_000 + v,
        created_by: "user",
        ingredients: Array.from({ length: 14 }, (_, k) => ({
          ingredient_id: `ing${(r * 14 + k) % size.ingredients}`,
          measurement: { value: { n: k + 1, d: 4 }, unit: "tbsp" },
        })),
        sections: [
          {
            type: "section",
            header: "Method",
            contents: Array.from({ length: 10 }, (_, k) => ({
              type: "instruction",
              id: `ins${r}-${v}-${k}`,
              verb: "stir",
              description: `Stir the mixture gently for a while until it is combined, step ${k}.`,
              duration_seconds: 60 * k,
              notes: [],
            })),
          },
        ],
      }));
      recipes.set(
        `rec${r}`.padEnd(12, "-"),
        JSON.stringify({
          id: `rec${r}`,
          title: `Recipe ${r}`,
          subtitle: "A reliable favourite",
          labels: [],
          versions,
          created_at: 1_700_000_000_000,
          updated_at: 1_700_000_000_000,
        }),
      );
    }
  });
  return doc;
}

async function main(): Promise<void> {
  console.log(`node ${process.version}, ${process.platform} ${process.arch}`);
  const loadStart = performance.now();
  const ring = SigningKeyRing.generate();
  console.log(`(keygen of one ring key: ${(performance.now() - loadStart).toFixed(1)} ms)\n`);

  // ----- Tokens -----
  console.log("== Access token (ML-DSA-65) ==");
  const owner = testUser("owner", "Owner");
  const issued = issueAccessToken(ring, {
    issuer: ISSUER,
    user_id: owner.user_id,
    ttl_seconds: 3600,
  });
  const verifyOptions = { issuer: ISSUER, audience: ISSUER };
  console.log(`token length: ${issued.token.length} characters`);
  const firstVerify = time(() => verifyJwt(issued.token, ring, verifyOptions));
  console.log(`first verify (cold JIT): ${firstVerify.toFixed(1)} ms`);
  const verify: number[] = [];
  const sign: number[] = [];
  const keygen: number[] = [];
  for (let i = 0; i < 200; i++) {
    verify.push(time(() => verifyJwt(issued.token, ring, verifyOptions)));
  }
  for (let i = 0; i < 50; i++) {
    sign.push(
      time(() =>
        issueAccessToken(ring, { issuer: ISSUER, user_id: owner.user_id, ttl_seconds: 3600 }),
      ),
    );
    keygen.push(time(() => ml_dsa65.keygen(randomBytes(32))));
  }
  row("verifyJwt (warm)", verify);
  row("issueAccessToken: sign (warm)", sign);
  row(
    "ring key from seed (ml_dsa65.keygen)",
    keygen,
    "per key, paid by a Node process; the edge reads public keys and derives none",
  );

  // ----- Base64 -----
  console.log("\n== Base64 of the book state ==");
  const sample = Y.encodeStateAsUpdate(buildBook(SIZES[3] ?? SIZES[0]!));
  console.log(`huge book state: ${(sample.length / 1024).toFixed(0)} KB`);
  const text = Buffer.from(sample).toString("base64");
  const viaBufferEnc: number[] = [];
  const viaBufferDec: number[] = [];
  const viaBtoaEnc: number[] = [];
  const viaBtoaDec: number[] = [];
  for (let i = 0; i < 30; i++) {
    viaBufferEnc.push(time(() => Buffer.from(sample).toString("base64")));
    viaBufferDec.push(time(() => Buffer.from(text, "base64")));
    viaBtoaEnc.push(time(() => toBase64(sample)));
    viaBtoaDec.push(time(() => atob(text)));
  }
  row("encode with Buffer", viaBufferEnc);
  row("encode with btoa (shared toBase64)", viaBtoaEnc);
  row("decode with Buffer", viaBufferDec);
  row("decode with atob (binary string only)", viaBtoaDec);

  // ----- /sync -----
  console.log("\n== POST /sync, client sends its whole copy plus one edit ==");
  for (const size of SIZES) {
    const clientDoc = buildBook(size);
    const books = new LocalMemoryStore();
    const users = new LocalMemoryStore();
    const access = new LocalMemoryStore();
    await users.save(owner.user_id, Y.encodeStateAsUpdate(testUserDoc(owner)));
    const { app } = createSyncApp({
      issuer: ISSUER,
      corsOrigins: [WEB],
      stores: { books, users, auth_state: new LocalMemoryStore(), book_access: access },
      ring: () => ring,
    });
    // The client's work (encoding and base64 of its copy) is not the server's, so it is outside the timer
    const makeRequest = (): Request => {
      clientDoc.getMap<string>("book_meta").set("touched", String(Math.random()));
      const update = Buffer.from(Y.encodeStateAsUpdate(clientDoc)).toString("base64");
      return new Request("https://sync.example.com/sync", {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${issued.token}` },
        body: JSON.stringify({ book_id: "bench-book", update }),
      });
    };
    let request = makeRequest();
    const first = await timeAsync(() => app.fetch(request));
    const warm: number[] = [];
    let bytes = 0;
    for (let i = 0; i < 30; i++) {
      let res: Response | undefined;
      request = makeRequest();
      warm.push(
        await timeAsync(async () => {
          res = await app.fetch(request);
        }),
      );
      if (res === undefined || res.status !== 200) throw new Error(`sync answered ${res?.status}`);
      bytes = (await res.text()).length;
    }
    const state = Y.encodeStateAsUpdate(clientDoc);
    console.log(
      `\n${size.name}: ${size.recipes} recipes x ${size.versions} versions, ${size.ingredients} ingredients; ` +
        `state ${(state.length / 1024).toFixed(0)} KB, response ${(bytes / 1024).toFixed(0)} KB base64`,
    );
    console.log(`  first request (cold, includes the book's creation): ${first.toFixed(1)} ms`);
    row("  warm /sync as owner (end to end)", warm);

    // Where the time goes, on the same book
    const serverState = Y.encodeStateAsUpdate(clientDoc);
    const apply: number[] = [];
    const encode: number[] = [];
    const parts: number[] = [];
    for (let i = 0; i < 20; i++) {
      const d = new Y.Doc();
      apply.push(time(() => Y.applyUpdate(d, serverState)));
      encode.push(time(() => Y.encodeStateAsUpdate(d)));
      parts.push(
        time(() =>
          JSON.stringify({ update: Buffer.from(serverState).toString("base64"), role: "owner" }),
        ),
      );
    }
    row("    Y.applyUpdate of the stored state", apply);
    row("    Y.encodeStateAsUpdate", encode);
    row("    base64 (Buffer) + JSON of the answer", parts);
  }

  // ----- The same, as a viewer, whose update is compared by snapshot -----
  console.log("\n== POST /sync as a viewer (the update is compared with Y.snapshot) ==");
  {
    const size = SIZES[1] ?? SIZES[0]!;
    const viewer = testUser("viewer", "Viewer");
    const clientDoc = buildBook(size);
    const books = new LocalMemoryStore();
    const users = new LocalMemoryStore();
    const access = new LocalMemoryStore();
    await users.save(owner.user_id, Y.encodeStateAsUpdate(testUserDoc(owner)));
    await users.save(viewer.user_id, Y.encodeStateAsUpdate(testUserDoc(viewer)));
    const { app, books: service } = createSyncApp({
      issuer: ISSUER,
      corsOrigins: [WEB],
      stores: { books, users, auth_state: new LocalMemoryStore(), book_access: access },
      ring: () => ring,
    });
    await service.sync("viewer-book", owner.user_id, Y.encodeStateAsUpdate(clientDoc));
    const request = await service.requestAccess("viewer-book", viewer.user_id, "Viewer", "viewer");
    if (!request.ok) throw new Error(request.reason);
    await service.approve("viewer-book", owner.user_id, request.value.id, undefined);
    const viewerToken = issueAccessToken(ring, {
      issuer: ISSUER,
      user_id: viewer.user_id,
      ttl_seconds: 3600,
    }).token;
    const body = JSON.stringify({
      book_id: "viewer-book",
      update: Buffer.from(Y.encodeStateAsUpdate(clientDoc)).toString("base64"),
    });
    const times: number[] = [];
    for (let i = 0; i < 20; i++) {
      times.push(
        await timeAsync(async () => {
          const res = await app.fetch(
            new Request("https://sync.example.com/sync", {
              method: "POST",
              headers: {
                "content-type": "application/json",
                authorization: `Bearer ${viewerToken}`,
              },
              body,
            }),
          );
          if (res.status !== 200)
            throw new Error(`viewer sync answered ${res.status}: ${await res.text()}`);
        }),
      );
    }
    row(`  warm /sync as viewer, ${size.name} book`, times);
  }
}

await main();

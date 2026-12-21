import { getRequestListener } from "@hono/node-server";
import request from "supertest";
import { describe, expect, it } from "vitest";
import { SigningKeyRing } from "../../auth/signingKeys.ts";
import { createHttpApp, NODE_ADAPTER_OPTIONS } from "../createHttpApp.ts";

const issuer = "https://sync.example.com";
const ORIGIN = "http://app.test";

function createTestHttpApp() {
  const ring = SigningKeyRing.generate();
  const app = createHttpApp({
    corsOrigins: [ORIGIN],
    wellKnown: { ring: () => ring, issuer },
    routes: (http) => {
      http.get("/native", (c) => c.json({ native: true }));
      http.get("/books", (c) => c.json({ books: [] }));
    },
  });
  return { app, listener: getRequestListener(app.fetch, NODE_ADAPTER_OPTIONS), ring };
}

describe("createHttpApp", () => {
  it("answers the well-known routes itself, with CORS", async () => {
    const { listener, ring } = createTestHttpApp();
    const res = await request(listener).get("/.well-known/jwks.json").set("Origin", ORIGIN);
    expect(res.status).toBe(200);
    expect(res.body).toEqual(ring.jwks());
    expect(res.headers["access-control-allow-origin"]).toBe(ORIGIN);
  });

  it("answers a route mounted with `routes`, with CORS", async () => {
    const { listener } = createTestHttpApp();
    const res = await request(listener).get("/native").set("Origin", ORIGIN);
    expect(res.body).toEqual({ native: true });
    expect(res.headers["access-control-allow-origin"]).toBe(ORIGIN);
    expect(res.headers["access-control-allow-credentials"]).toBe("true");
    expect(res.headers["vary"]).toBe("Origin");
  });

  it("gives an unlisted origin no permission", async () => {
    const { listener } = createTestHttpApp();
    const res = await request(listener).get("/native").set("Origin", "http://evil.test");
    expect(res.headers["access-control-allow-origin"]).toBeUndefined();
  });

  it("answers a preflight request without calling the route", async () => {
    const { listener } = createTestHttpApp();
    const res = await request(listener)
      .options("/native")
      .set("Origin", ORIGIN)
      .set("Access-Control-Request-Method", "POST");
    expect(res.status).toBe(204);
    expect(res.headers["access-control-allow-origin"]).toBe(ORIGIN);
  });

  it("serves a path with or without its trailing slash", async () => {
    const { listener } = createTestHttpApp();
    await request(listener).get("/books").expect(200);
    await request(listener).get("/books/").expect(200);
  });

  it("answers an unknown path with 404", async () => {
    const { listener } = createTestHttpApp();
    await request(listener).get("/nothing-here").expect(404);
  });

  it("answers without the Node adapter, as the edge will", async () => {
    const { app } = createTestHttpApp();
    const res = await app.request("/native");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ native: true });
  });
});

import { getRequestListener } from "@hono/node-server";
import express from "express";
import request from "supertest";
import { describe, expect, it } from "vitest";
import { SigningKeyRing } from "../../auth/signingKeys.ts";
import { createHttpApp, NODE_ADAPTER_OPTIONS } from "../createHttpApp.ts";

const issuer = "https://sync.example.com";
const ORIGIN = "http://app.test";

function createTestHttpApp() {
  const legacy = express();
  legacy.use(express.json());
  legacy.post("/echo", (req, res) => {
    res.status(201).json({ got: req.body });
  });
  legacy.get("/slow", async (_req, res) => {
    await new Promise((resolve) => setTimeout(resolve, 5));
    res.send("done");
  });
  const ring = SigningKeyRing.generate();
  const app = createHttpApp({
    corsOrigins: [ORIGIN],
    wellKnown: { ring: () => ring, issuer },
    routes: (http) => {
      http.get("/native", (c) => c.json({ native: true }));
    },
    legacy,
  });
  return { app, listener: getRequestListener(app.fetch, NODE_ADAPTER_OPTIONS), ring };
}

describe("createHttpApp", () => {
  it("answers the Hono routes itself, with CORS", async () => {
    const { listener, ring } = createTestHttpApp();
    const res = await request(listener).get("/.well-known/jwks.json").set("Origin", ORIGIN);
    expect(res.status).toBe(200);
    expect(res.body).toEqual(ring.jwks());
    expect(res.headers["access-control-allow-origin"]).toBe(ORIGIN);
  });

  it("answers a route mounted with `routes` before the bridge, with CORS", async () => {
    const { listener } = createTestHttpApp();
    const res = await request(listener).get("/native").set("Origin", ORIGIN);
    expect(res.body).toEqual({ native: true });
    expect(res.headers["access-control-allow-origin"]).toBe(ORIGIN);
  });

  it("hands every other path to the Express routers, with their body", async () => {
    const { listener } = createTestHttpApp();
    const res = await request(listener).post("/echo").send({ a: 1 });
    expect(res.status).toBe(201);
    expect(res.body).toEqual({ got: { a: 1 } });
  });

  it("waits for an Express route that answers later", async () => {
    const { listener } = createTestHttpApp();
    const res = await request(listener).get("/slow");
    expect(res.status).toBe(200);
    expect(res.text).toBe("done");
  });

  it("puts the CORS headers on an Express route's answer", async () => {
    const { listener } = createTestHttpApp();
    const res = await request(listener).post("/echo").set("Origin", ORIGIN).send({});
    expect(res.headers["access-control-allow-origin"]).toBe(ORIGIN);
    expect(res.headers["access-control-allow-credentials"]).toBe("true");
    expect(res.headers["vary"]).toBe("Origin");
  });

  it("gives an unlisted origin no permission on an Express route", async () => {
    const { listener } = createTestHttpApp();
    const res = await request(listener).post("/echo").set("Origin", "http://evil.test").send({});
    expect(res.headers["access-control-allow-origin"]).toBeUndefined();
  });

  it("answers a preflight request for an Express route without calling it", async () => {
    const { listener } = createTestHttpApp();
    const res = await request(listener)
      .options("/echo")
      .set("Origin", ORIGIN)
      .set("Access-Control-Request-Method", "POST");
    expect(res.status).toBe(204);
    expect(res.headers["access-control-allow-origin"]).toBe(ORIGIN);
  });

  it("answers an unknown path with Express's 404", async () => {
    const { listener } = createTestHttpApp();
    await request(listener).get("/nothing-here").expect(404);
  });

  it("says so when the Express routers are asked for without the Node adapter", async () => {
    const { app } = createTestHttpApp();
    const res = await app.request("/echo", { method: "POST" });
    expect(res.status).toBe(500);
    expect(await res.text()).toContain("Node adapter");
  });
});

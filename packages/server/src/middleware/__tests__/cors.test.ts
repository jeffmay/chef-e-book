import express from "express";
import request from "supertest";
import { describe, expect, it } from "vitest";
import { createCors, parseCorsOrigins } from "../cors.ts";

function createTestApp() {
  const app = express();
  app.use(createCors(["http://app.test"]));
  app.get("/thing", (_req, res) => {
    res.json({ ok: true });
  });
  return app;
}

describe("createCors", () => {
  it("allows a listed origin", async () => {
    const response = await request(createTestApp()).get("/thing").set("Origin", "http://app.test");

    expect(response.headers["access-control-allow-origin"]).toBe("http://app.test");
    expect(response.headers["vary"]).toBe("Origin");
  });

  it("gives no permission to an unlisted origin", async () => {
    const response = await request(createTestApp()).get("/thing").set("Origin", "http://evil.test");

    expect(response.headers["access-control-allow-origin"]).toBeUndefined();
  });

  it("answers a preflight request", async () => {
    const response = await request(createTestApp())
      .options("/thing")
      .set("Origin", "http://app.test")
      .set("Access-Control-Request-Method", "POST");

    expect(response.status).toBe(204);
    expect(response.headers["access-control-allow-headers"]).toBe(
      "Content-Type, Authorization, X-Chefe-User",
    );
    expect(response.headers["access-control-allow-credentials"]).toBe("true");
    expect(response.headers["access-control-allow-methods"]).toContain("POST");
  });
});

describe("parseCorsOrigins", () => {
  it("splits on commas and drops blanks and trailing slashes", () => {
    expect(parseCorsOrigins("http://a.test/, http://b.test,,")).toEqual([
      "http://a.test",
      "http://b.test",
    ]);
  });
});

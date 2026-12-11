import express from "express";
import request from "supertest";
import { describe, expect, it } from "vitest";
import { SigningKeyRing } from "../../auth/signingKeys.ts";
import { createWellKnownRouter } from "../wellKnown.ts";

describe("GET /.well-known/jwks.json", () => {
  it("serves the public signing keys", async () => {
    const ring = SigningKeyRing.generate();
    const app = express();
    app.use(
      "/.well-known",
      createWellKnownRouter(() => ring),
    );
    const res = await request(app).get("/.well-known/jwks.json");
    expect(res.status).toBe(200);
    expect(res.body).toEqual(ring.jwks());
    expect(res.headers["cache-control"]).toBe("public, max-age=300");
  });
});

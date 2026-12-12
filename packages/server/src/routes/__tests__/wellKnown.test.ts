import express from "express";
import request from "supertest";
import { describe, expect, it } from "vitest";
import { SigningKeyRing } from "../../auth/signingKeys.ts";
import { createWellKnownRouter } from "../wellKnown.ts";

const issuer = "https://sync.example.com";

function createTestApp() {
  const ring = SigningKeyRing.generate();
  const app = express();
  app.use("/.well-known", createWellKnownRouter({ ring: () => ring, issuer }));
  return { app, ring };
}

describe("GET /.well-known/jwks.json", () => {
  it("serves the public signing keys", async () => {
    const { app, ring } = createTestApp();
    const res = await request(app).get("/.well-known/jwks.json");
    expect(res.status).toBe(200);
    expect(res.body).toEqual(ring.jwks());
    expect(res.headers["cache-control"]).toBe("public, max-age=300");
  });
});

describe("GET /.well-known/oauth-authorization-server", () => {
  it("describes the token endpoint and what it supports", async () => {
    const { app } = createTestApp();
    const res = await request(app).get("/.well-known/oauth-authorization-server");
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      issuer,
      token_endpoint: `${issuer}/oauth/token`,
      jwks_uri: `${issuer}/.well-known/jwks.json`,
      grant_types_supported: ["authorization_code", "refresh_token"],
      code_challenge_methods_supported: ["S256"],
      token_endpoint_auth_methods_supported: ["none"],
      passkey_login_endpoint: `${issuer}/auth/login/options`,
    });
  });
});

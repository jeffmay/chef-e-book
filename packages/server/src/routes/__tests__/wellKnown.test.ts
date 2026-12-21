import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import { SigningKeyRing } from "../../auth/signingKeys.ts";
import { createWellKnownRoutes } from "../wellKnown.ts";

const issuer = "https://sync.example.com";

function createTestApp() {
  const ring = SigningKeyRing.generate();
  const app = new Hono();
  app.route("/.well-known", createWellKnownRoutes({ ring: () => ring, issuer }));
  return { app, ring };
}

describe("GET /.well-known/jwks.json", () => {
  it("serves the public signing keys", async () => {
    const { app, ring } = createTestApp();
    const res = await app.request("/.well-known/jwks.json");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual(ring.jwks());
    expect(res.headers.get("cache-control")).toBe("public, max-age=300");
  });

  it("serves the keys the ring has now, not the ones it had when the app was made", async () => {
    let ring = SigningKeyRing.generate();
    const app = new Hono();
    app.route("/.well-known", createWellKnownRoutes({ ring: () => ring, issuer }));
    ring = SigningKeyRing.generate();
    const res = await app.request("/.well-known/jwks.json");
    expect(await res.json()).toEqual(ring.jwks());
  });
});

describe("GET /.well-known/oauth-authorization-server", () => {
  it("describes the token endpoint and what it supports", async () => {
    const { app } = createTestApp();
    const res = await app.request("/.well-known/oauth-authorization-server");
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("public, max-age=300");
    expect(await res.json()).toMatchObject({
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

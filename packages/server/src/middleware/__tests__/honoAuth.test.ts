import { fixedId, SESSION_USER_HEADER, UserId } from "@recipe-book/shared";
import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import { issueAccessToken } from "../../auth/jwt.ts";
import { SigningKeyRing } from "../../auth/signingKeys.ts";
import {
  createHonoAuthenticate,
  honoAuthOf,
  optionalHonoAuthOf,
  type AuthEnv,
} from "../honoAuth.ts";

const ISSUER = "https://sync.example.com";
const NOW = 1_800_000_000_000;
const user = fixedId(UserId, "user-1");
const ring = SigningKeyRing.generate(NOW);
const options = {
  ring: () => ring,
  issuer: ISSUER,
  allowedOrigins: ["https://app.example.com"],
  now: () => NOW,
} as const;
const token = issueAccessToken(ring, {
  issuer: ISSUER,
  user_id: user,
  ttl_seconds: 60,
  now: NOW,
}).token;

function createTestApp(required: boolean) {
  const app = new Hono<AuthEnv>();
  app.use(createHonoAuthenticate(options, required));
  app.get("/me", (c) => c.json({ user_id: required ? honoAuthOf(c).user_id : null }));
  app.get("/maybe", (c) => c.json({ user_id: optionalHonoAuthOf(c)?.user_id ?? null }));
  return app;
}

describe("createHonoAuthenticate", () => {
  it("gives a route the user a bearer token names", async () => {
    const res = await createTestApp(true).request("/me", {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ user_id: user });
  });

  it("answers 401 with a JSON error when a token is required and missing", async () => {
    const res = await createTestApp(true).request("/me");
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: "Log in to this server first." });
  });

  it("lets a route see no user when the token is optional and missing", async () => {
    const res = await createTestApp(false).request("/maybe");
    expect(await res.json()).toEqual({ user_id: null });
  });

  it("refuses a bad token even when it is optional", async () => {
    const res = await createTestApp(false).request("/maybe", {
      headers: { Authorization: "Bearer nope" },
    });
    expect(res.status).toBe(401);
  });

  it("reads the cookies and the user header the browser sends", async () => {
    const app = createTestApp(true);
    const mine = await app.request("/me", {
      headers: { Cookie: `chefe_at.0=${token}`, [SESSION_USER_HEADER]: user },
    });
    expect(mine.status).toBe(200);
    const another = await app.request("/me", {
      headers: { Cookie: `chefe_at.0=${token}`, [SESSION_USER_HEADER]: "someone-else" },
    });
    expect(another.status).toBe(401);
  });

  it("refuses a cookie-authenticated change from another origin with 403", async () => {
    const res = await createTestApp(true).request("/me", {
      method: "POST",
      headers: { Cookie: `chefe_at.0=${token}`, Origin: "https://evil.example.com" },
    });
    expect(res.status).toBe(403);
  });

  it("throws when a route asks for the user and the middleware did not run", async () => {
    const app = new Hono<AuthEnv>();
    app.get("/me", (c) => c.json({ user_id: honoAuthOf(c).user_id }));
    const res = await app.request("/me");
    expect(res.status).toBe(500);
  });
});

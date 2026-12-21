import { fixedId, UserId } from "@recipe-book/shared";
import { describe, expect, it } from "vitest";
import { issueAccessToken } from "../../auth/jwt.ts";
import { SigningKeyRing } from "../../auth/signingKeys.ts";
import { VerifyKeyRing } from "../../auth/verifyKeys.ts";
import {
  authenticateRequest,
  type RequestFacts,
  type RequireUserOptions,
} from "../authenticateRequest.ts";

const ISSUER = "https://sync.example.com";
const WEB = "https://app.example.com";
const NOW = 1_800_000_000_000;
const user = fixedId(UserId, "user-1");

const ring = SigningKeyRing.generate(NOW);
const options = {
  ring: () => ring,
  issuer: ISSUER,
  allowedOrigins: [WEB],
  now: () => NOW,
} as const satisfies RequireUserOptions;

function tokenFor(userId: UserId, ttlSeconds = 60): string {
  return issueAccessToken(ring, {
    issuer: ISSUER,
    user_id: userId,
    ttl_seconds: ttlSeconds,
    now: NOW,
  }).token;
}

function facts(overrides: Partial<RequestFacts> = {}): RequestFacts {
  return {
    method: "GET",
    authorization: undefined,
    cookie: undefined,
    origin: undefined,
    session_user: undefined,
    ...overrides,
  };
}

describe("authenticateRequest", () => {
  it("lets a request with no token through as anonymous when none is required", async () => {
    expect(await authenticateRequest(options, false, facts())).toEqual({ kind: "anonymous" });
  });

  it("refuses a request with no token with 401 when one is required", async () => {
    expect(await authenticateRequest(options, true, facts())).toEqual({
      kind: "refused",
      status: 401,
      error: "Log in to this server first.",
    });
  });

  it("accepts a bearer token", async () => {
    const outcome = await authenticateRequest(
      options,
      true,
      facts({ authorization: `Bearer ${tokenFor(user)}`, method: "POST" }),
    );
    expect(outcome).toMatchObject({ kind: "ok", auth: { user_id: user, via: "bearer" } });
  });

  it("accepts a token in the cookies, split in chunks", async () => {
    const token = tokenFor(user);
    const cookie = `chefe_at.0=${token.slice(0, 3800)}; chefe_at.1=${token.slice(3800)}`;
    expect(await authenticateRequest(options, true, facts({ cookie }))).toMatchObject({
      kind: "ok",
      auth: { user_id: user, via: "cookie" },
    });
  });

  it("prefers the bearer header to the cookies", async () => {
    const other = fixedId(UserId, "user-2");
    const outcome = await authenticateRequest(
      options,
      true,
      facts({ authorization: `Bearer ${tokenFor(user)}`, cookie: `chefe_at.0=${tokenFor(other)}` }),
    );
    expect(outcome).toMatchObject({ kind: "ok", auth: { user_id: user } });
  });

  it("refuses a token that does not verify, even when none is required", async () => {
    const outcome = await authenticateRequest(
      options,
      false,
      facts({ authorization: "Bearer not.a.token" }),
    );
    expect(outcome).toMatchObject({ kind: "refused", status: 401 });
  });

  it("refuses an expired token", async () => {
    const outcome = await authenticateRequest(
      { ...options, now: () => NOW + 120_000 },
      true,
      facts({ authorization: `Bearer ${tokenFor(user, 60)}` }),
    );
    expect(outcome).toMatchObject({ kind: "refused", status: 401 });
  });

  it("ignores an Authorization header that is not a bearer token", async () => {
    expect(
      await authenticateRequest(options, false, facts({ authorization: "Basic abc" })),
    ).toEqual({
      kind: "anonymous",
    });
  });

  describe("when the browser's cookies are another user's", () => {
    const cookie = () => `chefe_at.0=${tokenFor(user)}`;

    it("refuses with 401 when a token is required", async () => {
      const outcome = await authenticateRequest(
        options,
        true,
        facts({ cookie: cookie(), session_user: "someone-else" }),
      );
      expect(outcome).toMatchObject({ kind: "refused", status: 401 });
    });

    it("carries on as anonymous when a token is optional", async () => {
      const outcome = await authenticateRequest(
        options,
        false,
        facts({ cookie: cookie(), session_user: "someone-else" }),
      );
      expect(outcome).toEqual({ kind: "anonymous" });
    });

    it("accepts the session when the named user is the token's", async () => {
      const outcome = await authenticateRequest(
        options,
        true,
        facts({ cookie: cookie(), session_user: user }),
      );
      expect(outcome).toMatchObject({ kind: "ok" });
    });
  });

  describe("a change made with a cookie", () => {
    const cookie = () => `chefe_at.0=${tokenFor(user)}`;

    it("needs the web app's origin (CSRF)", async () => {
      for (const origin of [undefined, "https://evil.example.com"]) {
        expect(
          await authenticateRequest(
            options,
            true,
            facts({ method: "POST", cookie: cookie(), origin }),
          ),
        ).toMatchObject({ kind: "refused", status: 403 });
      }
    });

    it("goes through from the web app's origin", async () => {
      expect(
        await authenticateRequest(
          options,
          true,
          facts({ method: "DELETE", cookie: cookie(), origin: WEB }),
        ),
      ).toMatchObject({ kind: "ok" });
    });

    it("is not checked for a read", async () => {
      for (const method of ["GET", "HEAD", "OPTIONS"]) {
        expect(
          await authenticateRequest(options, true, facts({ method, cookie: cookie() })),
        ).toMatchObject({ kind: "ok" });
      }
    });

    it("is not checked for a bearer token, which a page cannot send by itself", async () => {
      expect(
        await authenticateRequest(
          options,
          true,
          facts({ method: "POST", authorization: `Bearer ${tokenFor(user)}` }),
        ),
      ).toMatchObject({ kind: "ok" });
    });
  });

  describe("keys that are only public, and read on use", () => {
    const bearer = () => facts({ authorization: `Bearer ${tokenFor(user)}` });

    it("checks a token with a ring that cannot sign", async () => {
      // Only the public parts, as the edge has them: no secret key to leak
      const publicOnly = new VerifyKeyRing(
        ring.keys.map(({ kid, public_key, created_at }) => ({ kid, public_key, created_at })),
      );
      expect(publicOnly.keys.every((k) => !("secret_key" in k))).toBe(true);
      const outcome = await authenticateRequest(
        { ...options, ring: () => publicOnly },
        true,
        bearer(),
      );
      expect(outcome).toMatchObject({ kind: "ok", auth: { user_id: user } });
    });

    it("reloads the keys once for a token naming a key it has not read yet, then accepts it", async () => {
      const stale = new VerifyKeyRing([]);
      let reloads = 0;
      const outcome = await authenticateRequest(
        {
          ...options,
          ring: () => stale,
          reloadRing: async () => {
            reloads++;
            return ring;
          },
        },
        true,
        bearer(),
      );
      expect(outcome).toMatchObject({ kind: "ok" });
      expect(reloads).toBe(1);
    });

    it("refuses a token whose key is still unknown after the reload", async () => {
      let reloads = 0;
      const outcome = await authenticateRequest(
        {
          ...options,
          ring: () => new VerifyKeyRing([]),
          reloadRing: async () => {
            reloads++;
            return new VerifyKeyRing([]);
          },
        },
        true,
        bearer(),
      );
      expect(outcome).toMatchObject({
        kind: "refused",
        status: 401,
        error: "Invalid access token: unknown signing key",
      });
      expect(reloads).toBe(1);
    });

    it("does not reload for a token that fails for another reason", async () => {
      let reloads = 0;
      const outcome = await authenticateRequest(
        {
          ...options,
          now: () => NOW + 120_000,
          reloadRing: async () => {
            reloads++;
            return ring;
          },
        },
        true,
        facts({ authorization: `Bearer ${tokenFor(user, 60)}` }),
      );
      expect(outcome).toMatchObject({ kind: "refused", status: 401 });
      expect(reloads).toBe(0);
    });
  });
});

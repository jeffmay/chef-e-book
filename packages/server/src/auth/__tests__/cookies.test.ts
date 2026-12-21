import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import {
  clearAuthCookies,
  parseCookies,
  readAccessTokenCookie,
  readRefreshTokenCookie,
  setAccessTokenCookies,
  setRefreshTokenCookie,
} from "../cookies.ts";

const settings = { same_site: "lax", secure: true } as const;

describe("parseCookies", () => {
  it("reads pairs, decodes values and skips malformed ones", () => {
    const cookies = parseCookies("a=1; b = two%20words ; junk; c=%E0%A4%A; =x");
    expect([...cookies]).toEqual([
      ["a", "1"],
      ["b", "two words"],
    ]);
  });

  it("reads nothing from no header", () => {
    expect(parseCookies(undefined).size).toBe(0);
  });
});

describe("access token cookies", () => {
  function app(token: string) {
    const server = new Hono();
    server.get("/set", (c) => {
      setAccessTokenCookies(c, token, settings, 60_000);
      return c.body(null);
    });
    server.get("/read", (c) =>
      c.json({ token: readAccessTokenCookie(c.req.header("Cookie")) ?? null }),
    );
    server.get("/clear", (c) => {
      clearAuthCookies(c, settings);
      return c.body(null);
    });
    server.get("/refresh", (c) => {
      setRefreshTokenCookie(c, "refresh-token", settings, 30 * 24 * 60 * 60 * 1000);
      return c.body(null);
    });
    server.get("/forever", (c) => {
      setRefreshTokenCookie(c, "refresh-token", settings, 1000 * 24 * 60 * 60 * 1000);
      return c.body(null);
    });
    return server;
  }

  it("splits a long token into chunks and joins them back", async () => {
    const token = "t".repeat(5000);
    const set = await app(token).request("/set");
    const cookies = set.headers.getSetCookie();
    const sent = cookies.map((c) => c.split(";")[0]).filter((c) => !c?.endsWith("="));
    expect(sent.map((c) => c?.split("=")[0])).toEqual(["chefe_at.0", "chefe_at.1"]);
    const read = await app(token).request("/read", { headers: { Cookie: sent.join("; ") } });
    expect(await read.json()).toEqual({ token });
  });

  it("sets the cookies HttpOnly, Secure and SameSite, for the token's lifetime", async () => {
    const set = await app("short").request("/set");
    const first = set.headers.getSetCookie().find((c) => c.startsWith("chefe_at.0="));
    expect(first).toContain("HttpOnly");
    expect(first).toContain("Secure");
    expect(first).toContain("SameSite=Lax");
    expect(first).toContain("Path=/");
    expect(first).toContain("Max-Age=60");
  });

  it("clears chunks a shorter token no longer needs", async () => {
    const set = await app("short").request("/set");
    const cookies = set.headers.getSetCookie();
    expect(cookies.find((c) => c.startsWith("chefe_at.1="))).toMatch(/Expires=Thu, 01 Jan 1970/);
  });

  it("refuses a token too large for its cookies", async () => {
    const res = await app("t".repeat(20_000)).request("/set");
    expect(res.status).toBe(500);
  });

  it("reads no token when there are no cookies", async () => {
    const read = await app("x").request("/read");
    expect(await read.json()).toEqual({ token: null });
  });

  it("scopes the refresh cookie to the oauth endpoints", async () => {
    const res = await app("x").request("/refresh");
    const cookie = res.headers.getSetCookie().find((c) => c.startsWith("chefe_rt="));
    expect(cookie).toContain("Path=/oauth");
    expect(cookie).toContain("Max-Age=2592000");
    expect(readRefreshTokenCookie("a=1; chefe_rt=refresh-token")).toBe("refresh-token");
    expect(readRefreshTokenCookie("a=1")).toBeUndefined();
  });

  it("keeps a refresh lifetime past the 400 days browsers allow from failing", async () => {
    const res = await app("x").request("/forever");
    expect(res.status).toBe(200);
    expect(res.headers.getSetCookie().find((c) => c.startsWith("chefe_rt="))).toContain(
      "Max-Age=34560000",
    );
  });

  it("clears every token cookie on logout, the refresh one on its own path", async () => {
    const res = await app("x").request("/clear");
    const cookies = res.headers.getSetCookie();
    expect(cookies.filter((c) => c.startsWith("chefe_at."))).toHaveLength(4);
    expect(cookies.find((c) => c.startsWith("chefe_rt="))).toContain("Path=/oauth");
    for (const cookie of cookies) expect(cookie).toMatch(/Expires=Thu, 01 Jan 1970/);
  });
});

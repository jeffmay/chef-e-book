import express from "express";
import request from "supertest";
import { describe, expect, it } from "vitest";
import {
  clearAuthCookies,
  parseCookies,
  readAccessTokenCookie,
  setAccessTokenCookies,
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
    const server = express();
    server.get("/set", (_req, res) => {
      setAccessTokenCookies(res, token, settings, 60_000);
      res.end();
    });
    server.get("/read", (req, res) => {
      res.json({ token: readAccessTokenCookie(req) ?? null });
    });
    server.get("/clear", (_req, res) => {
      clearAuthCookies(res, settings);
      res.end();
    });
    return server;
  }

  it("splits a long token into chunks and joins them back", async () => {
    const token = "t".repeat(5000);
    const set = await request(app(token)).get("/set");
    const raw = set.headers["set-cookie"];
    const cookies: string[] = Array.isArray(raw) ? raw : [];
    const sent = cookies.map((c) => c.split(";")[0]).filter((c) => !c?.endsWith("="));
    expect(sent.map((c) => c?.split("=")[0])).toEqual(["chefe_at.0", "chefe_at.1"]);
    const read = await request(app(token)).get("/read").set("Cookie", sent.join("; "));
    expect(read.body.token).toBe(token);
  });

  it("clears chunks a shorter token no longer needs", async () => {
    const set = await request(app("short")).get("/set");
    const raw = set.headers["set-cookie"];
    const cookies: string[] = Array.isArray(raw) ? raw : [];
    expect(cookies.find((c) => c.startsWith("chefe_at.1=;"))).toMatch(/Expires=Thu, 01 Jan 1970/);
  });

  it("refuses a token too large for its cookies", async () => {
    const res = await request(app("t".repeat(20_000))).get("/set");
    expect(res.status).toBe(500);
  });

  it("reads no token when there are no cookies", async () => {
    const read = await request(app("x")).get("/read");
    expect(read.body.token).toBeNull();
  });
});

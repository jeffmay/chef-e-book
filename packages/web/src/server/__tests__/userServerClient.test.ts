import { ServerUrl } from "@recipe-book/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { browserPasskeys, discoverServer, fetchTransport } from "../userServerClient.ts";

const fetchStub = vi.fn<typeof fetch>();

beforeEach(() => {
  fetchStub.mockReset();
  vi.stubGlobal("fetch", fetchStub);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

describe("fetchTransport", () => {
  it("sends JSON with the browser's cookies", async () => {
    fetchStub.mockResolvedValue(json({ ok: 1 }));
    const reply = await fetchTransport("https://sync.example.com")({
      method: "POST",
      path: "/users/sync",
      body: { update: "AA==" },
    });
    expect(reply).toEqual({ status: 200, body: { ok: 1 } });
    expect(fetchStub).toHaveBeenCalledWith("https://sync.example.com/users/sync", {
      method: "POST",
      credentials: "include",
      headers: { "Content-Type": "application/json" },
      body: '{"update":"AA=="}',
    });
  });

  it("sends no body for a GET, and reports a reply without JSON by its status", async () => {
    fetchStub.mockResolvedValue(new Response("oops", { status: 502 }));
    const reply = await fetchTransport("https://sync.example.com")({
      method: "GET",
      path: "/users/me",
    });
    expect(reply).toEqual({ status: 502, body: null });
    expect(fetchStub).toHaveBeenCalledWith("https://sync.example.com/users/me", {
      method: "GET",
      credentials: "include",
    });
  });
});

describe("fetchTransport headers", () => {
  it("names the user it acts for", async () => {
    fetchStub.mockResolvedValue(json({}));
    await fetchTransport("https://sync.example.com")({
      method: "GET",
      path: "/users/me",
      headers: { "X-Chefe-User": "ada" },
    });
    expect(fetchStub).toHaveBeenCalledWith("https://sync.example.com/users/me", {
      method: "GET",
      credentials: "include",
      headers: { "X-Chefe-User": "ada" },
    });
  });
});

describe("discoverServer", () => {
  it("uses the address the server signs tokens as", async () => {
    fetchStub.mockResolvedValue(json({ issuer: "https://sync.example.com" }));
    expect(await discoverServer(" https://Sync.Example.com/ ")).toEqual({
      ok: true,
      server: ServerUrl.type.assert("https://sync.example.com"),
    });
    expect(fetchStub.mock.calls[0]?.[0]).toBe(
      "https://sync.example.com/.well-known/oauth-authorization-server",
    );
  });

  it("refuses what is not an address, not a server, or not reachable", async () => {
    expect(await discoverServer("sync")).toMatchObject({ ok: false });
    expect(fetchStub).not.toHaveBeenCalled();

    fetchStub.mockResolvedValueOnce(json({ hello: "world" }));
    expect(await discoverServer("https://example.com")).toEqual({
      ok: false,
      message: "https://example.com is not a recipe book server.",
    });

    fetchStub.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    expect(await discoverServer("https://example.com")).toEqual({
      ok: false,
      message: "https://example.com could not be reached.",
    });
  });
});

describe("browserPasskeys", () => {
  it("refuses options that are not WebAuthn options before asking the browser", async () => {
    await expect(browserPasskeys.create({ challenge: 3 })).rejects.toThrow(
      "The server's passkey options are not valid",
    );
    await expect(browserPasskeys.get({ allowCredentials: "all" })).rejects.toThrow(
      "The server's passkey options are not valid",
    );
  });
});

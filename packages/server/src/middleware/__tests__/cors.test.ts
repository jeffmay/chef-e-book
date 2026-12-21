import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import { createCors, parseCorsOrigins } from "../cors.ts";

function createTestApp() {
  const app = new Hono();
  app.use(createCors(["http://app.test"]));
  app.get("/thing", (c) => c.json({ ok: true }));
  return app;
}

function call(method: string, headers: Record<string, string>) {
  return createTestApp().request("/thing", { method, headers });
}

describe("createCors", () => {
  it("allows a listed origin", async () => {
    const response = await call("GET", { Origin: "http://app.test" });

    expect(response.headers.get("access-control-allow-origin")).toBe("http://app.test");
    expect(response.headers.get("vary")).toBe("Origin");
    expect(await response.json()).toEqual({ ok: true });
  });

  it("gives no permission to an unlisted origin", async () => {
    const response = await call("GET", { Origin: "http://evil.test" });

    expect(response.headers.get("access-control-allow-origin")).toBeNull();
    expect(response.headers.get("vary")).toBe("Origin");
  });

  it("gives no permission to a request with no origin", async () => {
    const response = await call("GET", {});

    expect(response.headers.get("access-control-allow-origin")).toBeNull();
  });

  it("answers a preflight request", async () => {
    const response = await call("OPTIONS", {
      Origin: "http://app.test",
      "Access-Control-Request-Method": "POST",
    });

    expect(response.status).toBe(204);
    expect(response.headers.get("access-control-allow-headers")).toBe(
      "Content-Type, Authorization, X-Chefe-User",
    );
    expect(response.headers.get("access-control-allow-credentials")).toBe("true");
    expect(response.headers.get("access-control-allow-methods")).toContain("POST");
    expect(response.headers.get("access-control-max-age")).toBe("600");
  });

  it("answers a preflight request from an unlisted origin without permission", async () => {
    const response = await call("OPTIONS", { Origin: "http://evil.test" });

    expect(response.status).toBe(204);
    expect(response.headers.get("access-control-allow-origin")).toBeNull();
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

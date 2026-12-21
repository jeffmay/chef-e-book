import { describe, expect, it, vi } from "vitest";
import { Hono } from "hono";
import {
  adminExchange,
  AdminResponse,
  adminRouter,
  type AdminEnv,
  MAX_FORM_BYTES,
} from "../http.ts";

const SECURE = { "X-Test": "yes" };

function app(
  register: (router: ReturnType<typeof adminRouter>) => void,
  address: () => string | undefined = () => "203.0.113.7",
) {
  const router = adminRouter();
  register(router);
  const hono = new Hono<AdminEnv>();
  hono.use(adminExchange(address, SECURE));
  hono.route("/", router.hono);
  return hono;
}

const form = (body: string) =>
  new Request("http://admin.test/echo", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body,
  });

describe("AdminResponse", () => {
  it("answers HTML by default, with the headers set so far", async () => {
    const response = new AdminResponse().set({ "X-A": "1" }).status(201);
    response.send("<p>hi</p>");
    const built = response.finish();
    expect(built.status).toBe(201);
    expect(built.headers.get("content-type")).toBe("text/html; charset=utf-8");
    expect(built.headers.get("x-a")).toBe("1");
    expect(await built.text()).toBe("<p>hi</p>");
  });

  it("lets a later set replace an earlier header, whatever its case", () => {
    const response = new AdminResponse()
      .set("Cache-Control", "no-store")
      .set("cache-control", "no-cache");
    response.send("");
    expect(response.finish().headers.get("cache-control")).toBe("no-cache");
  });

  it("adds a charset to text types only", () => {
    const text = new AdminResponse().type("text/css");
    text.send("a{}");
    expect(text.finish().headers.get("content-type")).toBe("text/css; charset=utf-8");
    const image = new AdminResponse().type("image/png");
    image.send("x");
    expect(image.finish().headers.get("content-type")).toBe("image/png");
  });

  it("redirects with a status and no body, or 302 by default", () => {
    const see = new AdminResponse();
    see.redirect(303, "/login");
    expect(see.finish().status).toBe(303);
    const found = new AdminResponse();
    found.redirect("/x");
    const built = found.finish();
    expect(built.status).toBe(302);
    expect(built.headers.get("location")).toBe("/x");
  });

  it("serializes cookies with every attribute, maxAge in milliseconds", () => {
    const response = new AdminResponse();
    response.cookie("chefe_admin", "a b/c", {
      httpOnly: true,
      secure: true,
      sameSite: "strict",
      path: "/",
      maxAge: 43_200_000,
    });
    response.send("");
    expect(response.finish().headers.getSetCookie()).toEqual([
      "chefe_admin=a%20b%2Fc; Path=/; Max-Age=43200; HttpOnly; Secure; SameSite=Strict",
    ]);
  });

  it("expires a cookie it clears, with the attributes it was set with", () => {
    const response = new AdminResponse();
    response.clearCookie("chefe_admin", { httpOnly: true, secure: true, path: "/", maxAge: 5 });
    response.send("");
    expect(response.finish().headers.getSetCookie()).toEqual([
      "chefe_admin=; Path=/; HttpOnly; Secure; Expires=Thu, 01 Jan 1970 00:00:00 GMT; Max-Age=0",
    ]);
  });

  it("answers JSON", async () => {
    const response = new AdminResponse();
    response.json({ ok: true });
    const built = response.finish();
    expect(built.headers.get("content-type")).toBe("application/json; charset=utf-8");
    expect(await built.json()).toEqual({ ok: true });
  });

  it("refuses to finish a response nothing answered", () => {
    expect(() => new AdminResponse().finish()).toThrow("without answering");
  });
});

describe("adminExchange and adminRouter", () => {
  it("gives handlers the route's parameters, the query and lower-case headers", async () => {
    const seen = vi.fn();
    const hono = app((router) =>
      router.get("/things/:id", (req, res) => {
        seen(req.params, req.query, req.headers["x-custom"], req.method, req.ip);
        res.send("ok");
      }),
    );
    const response = await hono.request("/things/7?a=1&b=2&b=3", { headers: { "X-Custom": "v" } });
    expect(response.status).toBe(200);
    expect(response.headers.get("x-test")).toBe("yes");
    expect(seen).toHaveBeenCalledWith(
      { id: "7" },
      { a: "1", b: ["2", "3"] },
      "v",
      "GET",
      "203.0.113.7",
    );
  });

  it("decodes a posted form, with a repeated name as a list", async () => {
    const seen = vi.fn();
    const hono = app((router) =>
      router.post("/echo", (req, res) => {
        seen(req.body);
        res.send("ok");
      }),
    );
    await hono.request(form("name=Ada+Lovelace&tag=a&tag=b&empty="));
    expect(seen).toHaveBeenCalledWith({ name: "Ada Lovelace", tag: ["a", "b"], empty: "" });
  });

  it("treats a field named __proto__ as a plain field", async () => {
    const seen = vi.fn();
    const hono = app((router) =>
      router.post("/echo", (req, res) => {
        seen(req.body);
        res.send("ok");
      }),
    );
    await hono.request(form("__proto__=x&polluted=1"));
    const body: unknown = seen.mock.calls[0]?.[0];
    expect(Object.keys(body ?? {})).toEqual(["__proto__", "polluted"]);
    expect(Reflect.get({}, "polluted")).toBeUndefined();
  });

  it("leaves the body undefined for anything that is not a form", async () => {
    const seen = vi.fn();
    const hono = app((router) =>
      router.post("/echo", (req, res) => {
        seen(req.body);
        res.send("ok");
      }),
    );
    await hono.request("/echo", {
      method: "POST",
      body: "{}",
      headers: { "content-type": "application/json" },
    });
    expect(seen).toHaveBeenCalledWith(undefined);
  });

  it("refuses a form over 64 KB with 413 and a page, without running the handler", async () => {
    const handler = vi.fn();
    const hono = app((router) => router.post("/echo", handler));
    const response = await hono.request(form(`a=${"x".repeat(MAX_FORM_BYTES)}`));
    expect(response.status).toBe(413);
    expect(await response.text()).toContain("too long");
    expect(handler).not.toHaveBeenCalled();
  });

  it("takes a form of exactly 64 KB", async () => {
    const hono = app((router) => router.post("/echo", (_req, res) => res.send("ok")));
    const response = await hono.request(form(`a=${"x".repeat(MAX_FORM_BYTES - 2)}`));
    expect(response.status).toBe(200);
  });

  it("runs a path's middleware before its handler, and stops there when it does not call next", async () => {
    const handler = vi.fn((_req: unknown, res: AdminResponse) => res.send("inside"));
    const hono = app((router) => {
      router.use("/private", (req, res, next) => {
        if (req.headers["x-key"] === "k") next();
        else res.status(403).send("no");
      });
      router.get("/private", handler);
    });
    expect((await hono.request("/private")).status).toBe(403);
    expect(handler).not.toHaveBeenCalled();
    const allowed = await hono.request("/private", { headers: { "X-Key": "k" } });
    expect(await allowed.text()).toBe("inside");
  });

  it("gives middleware and handler the same request object", async () => {
    const seen = new Set<unknown>();
    const hono = app((router) => {
      router.use("/same", (req, _res, next) => {
        seen.add(req);
        next();
      });
      router.get("/same", (req, res) => {
        seen.add(req);
        res.send("ok");
      });
    });
    await hono.request("/same");
    expect(seen.size).toBe(1);
  });

  it("keeps parameters apart between requests", async () => {
    const hono = app((router) =>
      router.get("/t/:id", (req, res) => res.send(req.params["id"] ?? "")),
    );
    const [a, b] = await Promise.all([hono.request("/t/a"), hono.request("/t/b")]);
    expect([await a.text(), await b.text()]).toEqual(["a", "b"]);
  });
});

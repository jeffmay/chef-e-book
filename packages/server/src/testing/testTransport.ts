import type { ServerTransport } from "@recipe-book/shared";
import request from "supertest";
import { WEB_ORIGIN, type TestServer } from "./testServer.ts";

/** A browser's cookie jar for one server: what it would send back, by cookie name. */
export type CookieJar = Map<string, string>;

/**
 * Sends the shared API's requests to the test server as the web app's browser would: from
 * `WEB_ORIGIN`, keeping the cookies the server sets (and dropping the ones it clears).
 */
export function testTransport(server: TestServer, jar: CookieJar = new Map()): ServerTransport {
  return async ({ method, path, body, headers }) => {
    const verb =
      method === "GET" ? "get" : method === "PUT" ? "put" : method === "DELETE" ? "delete" : "post";
    let req = request(server.app)[verb](path).set("Origin", WEB_ORIGIN);
    for (const [name, value] of Object.entries(headers ?? {})) req = req.set(name, value);
    if (jar.size > 0) {
      req = req.set("Cookie", [...jar].map(([name, value]) => `${name}=${value}`).join("; "));
    }
    const res = await (body === undefined || body === null ? req : req.send(body));
    const raw = res.headers["set-cookie"];
    const list: string[] = Array.isArray(raw) ? raw : raw === undefined ? [] : [raw];
    for (const cookie of list) {
      const [pair = ""] = cookie.split(";");
      const eq = pair.indexOf("=");
      const name = pair.slice(0, eq).trim();
      const value = pair.slice(eq + 1);
      if (name === "") continue;
      if (value === "") jar.delete(name);
      else jar.set(name, value);
    }
    return { status: res.status, body: res.body };
  };
}

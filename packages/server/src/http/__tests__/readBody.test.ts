import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import { readBody } from "../readBody.ts";

const app = new Hono();
app.post("/", async (c) => c.json(await readBody(c)));

async function post(body: string | undefined, contentType?: string) {
  const res = await app.request("/", {
    method: "POST",
    ...(body !== undefined && { body }),
    ...(contentType !== undefined && { headers: { "Content-Type": contentType } }),
  });
  return res.json();
}

describe("readBody", () => {
  it("reads JSON", async () => {
    expect(await post('{"a":1}', "application/json")).toEqual({ ok: true, body: { a: 1 } });
  });

  it("reads JSON with a charset", async () => {
    expect(await post("[1]", "application/json; charset=utf-8")).toEqual({ ok: true, body: [1] });
  });

  it("reads a form as an object of strings", async () => {
    expect(
      await post(
        "grant_type=refresh_token&client_id=web%20app",
        "application/x-www-form-urlencoded",
      ),
    ).toEqual({ ok: true, body: { grant_type: "refresh_token", client_id: "web app" } });
  });

  it("has no body for an empty JSON request", async () => {
    expect(await post("  ", "application/json")).toEqual({ ok: true });
  });

  it("has no body for another type or none", async () => {
    expect(await post("hello", "text/plain")).toEqual({ ok: true });
    expect(await post(undefined)).toEqual({ ok: true });
  });

  it("reports JSON that does not parse", async () => {
    expect(await post("{oops", "application/json")).toEqual({
      ok: false,
      error: "The request body is not valid JSON.",
    });
  });
});

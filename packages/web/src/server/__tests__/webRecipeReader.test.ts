import { readFileSync } from "node:fs";
import { fixedId, ServerUrl, UserId, type UserServerApi } from "@recipe-book/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FAKE_ANSWER, FAKE_PAGE, stubJustTheRecipe } from "./fakeJustTheRecipe.ts";
import { fakeUserServer } from "./fakeUserServer.ts";
import { linkedServer } from "./linkedServer.ts";
import { JUST_THE_RECIPE_PATH, readWebRecipe } from "../webRecipeReader.ts";

const SERVER = ServerUrl.type.assert("https://main.example.com");
const OTHER = ServerUrl.type.assert("https://other.example.com");
const signal = () => new AbortController().signal;

let fetchStub: ReturnType<typeof stubJustTheRecipe>;

beforeEach(() => {
  fetchStub = stubJustTheRecipe();
  vi.spyOn(console, "warn").mockImplementation(() => {});
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/** A linked server that knows "Server Bread" on the page, and the calls it got. */
function linkedTo(state: "idle" | "logged_out" = "idle") {
  const server = fakeUserServer(SERVER);
  server.state.session = fixedId(UserId, "ada");
  server.pages.set(FAKE_PAGE, {
    title: "Server Bread",
    source_url: FAKE_PAGE,
    ingredient_lines: [],
    steps: ["Bake."],
    labels: [],
  });
  const apiFor = vi.fn((): UserServerApi => server.api);
  return { linked: { servers: [linkedServer(SERVER, state)], apiFor }, apiFor, server };
}

/** A host that forwards nothing answers with the app's own page. */
const notForwarded = () =>
  fetchStub.mockImplementation(async () => new Response("<!DOCTYPE html><html></html>"));

describe("readWebRecipe", () => {
  it("reads the page with no server linked", async () => {
    const result = await readWebRecipe(FAKE_PAGE, undefined, signal());

    expect(result).toMatchObject({ ok: true, recipe: { title: "Banana Bread" } });
  });

  it("does not ask a linked server when it can read the page itself", async () => {
    const { linked, apiFor } = linkedTo();
    const result = await readWebRecipe(FAKE_PAGE, linked, signal());

    expect(result).toMatchObject({ ok: true, recipe: { title: "Banana Bread" } });
    expect(apiFor).not.toHaveBeenCalled();
  });

  it("takes its word that a page has no recipe", async () => {
    const { linked, apiFor } = linkedTo();
    const result = await readWebRecipe("https://example.com/about", linked, signal());

    expect(result).toEqual({ ok: false, error: "No recipe was found on that page." });
    expect(apiFor).not.toHaveBeenCalled();
  });

  it("asks a linked server when JustTheRecipe cannot be reached from here", async () => {
    notForwarded();
    const { linked } = linkedTo();

    expect(await readWebRecipe(FAKE_PAGE, linked, signal())).toMatchObject({
      ok: true,
      recipe: { title: "Server Bread" },
    });
  });

  it("skips a server the user is logged out of", async () => {
    notForwarded();
    const { linked, apiFor } = linkedTo();
    linked.servers.unshift(linkedServer(OTHER, "logged_out"));
    await readWebRecipe(FAKE_PAGE, linked, signal());

    expect(apiFor.mock.calls).toEqual([[SERVER]]);
  });

  it("says why it could not be read when no server can help", async () => {
    notForwarded();
    const loggedOut = linkedTo("logged_out");
    const failed = { ok: false, error: "JustTheRecipe did not answer with JSON." };

    expect(await readWebRecipe(FAKE_PAGE, undefined, signal())).toEqual(failed);
    expect(await readWebRecipe(FAKE_PAGE, loggedOut.linked, signal())).toEqual(failed);
    expect(loggedOut.apiFor).not.toHaveBeenCalled();
    const { linked, server } = linkedTo();
    server.state.session = null;
    expect(await readWebRecipe(FAKE_PAGE, linked, signal())).toEqual(failed);
  });

  it("passes on a server's word that the page has no recipe", async () => {
    notForwarded();
    const { linked } = linkedTo();

    expect(await readWebRecipe("https://example.com/about", linked, signal())).toEqual({
      ok: false,
      error: "No recipe was found on that page.",
    });
  });

  it("answers nothing once the caller has given up", async () => {
    const controller = new AbortController();
    fetchStub.mockImplementation(async () => {
      controller.abort();
      throw new DOMException("Aborted", "AbortError");
    });
    const { linked, apiFor } = linkedTo();

    expect(await readWebRecipe(FAKE_PAGE, linked, controller.signal)).toBeUndefined();
    expect(apiFor).not.toHaveBeenCalled();
  });

  it("drops an answer that comes as the caller gives up", async () => {
    const controller = new AbortController();
    fetchStub.mockImplementation(async () => {
      controller.abort();
      return Response.json(FAKE_ANSWER);
    });

    expect(await readWebRecipe(FAKE_PAGE, undefined, controller.signal)).toBeUndefined();
  });
});

describe("the deployed app's redirects", () => {
  it("forward the path to JustTheRecipe, ahead of the rule that answers everything else", () => {
    const rules = readFileSync("public/_redirects", "utf8")
      .split("\n")
      .filter((line) => line.trim() !== "")
      .map((line) => line.trim().split(/\s+/));

    expect(rules[0]).toEqual([
      JUST_THE_RECIPE_PATH,
      "https://www.justtherecipe.com/extractRecipeAtUrl",
      "200",
    ]);
    expect(rules.at(-1)?.[0]).toBe("/*");
  });
});

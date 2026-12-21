import {
  createUserServerApi,
  ExtractRecipeResponse,
  testUser,
  RecipeExtractorError,
  type RecipeExtractor,
} from "@recipe-book/shared";
import { createServer } from "node:http";
import request from "supertest";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FAKE_WEB_RECIPE, fakeRecipeExtractor } from "../../testing/fakeRecipeExtractor.ts";
import { asUser, CLIENT_ID, createTestServer, ISSUER, signUp } from "../../testing/testServer.ts";
import { testTransport } from "../../testing/testTransport.ts";

async function setup(recipeExtractor: RecipeExtractor) {
  const server = createTestServer({}, { recipeExtractor });
  const ada = await signUp(server, testUser("ada", "Ada"), "ada");
  const extract = (body: object) => asUser(server, ada, "post", "/recipes/extract").send(body);
  return { server, ada, extract };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("POST /recipes/extract", () => {
  it("answers with the recipe on the page, asking for the normalized address", async () => {
    const { extractor, urls } = fakeRecipeExtractor();
    const { extract } = await setup(extractor);
    const res = await extract({ url: "recipes.example.com/bread#comments" }).expect(200);
    expect(urls).toEqual(["https://recipes.example.com/bread"]);
    expect(ExtractRecipeResponse.type.assert(res.body).recipe).toEqual({
      ...FAKE_WEB_RECIPE,
      source_url: "https://recipes.example.com/bread",
    });
  });

  it("needs someone logged in", async () => {
    const { extractor, urls } = fakeRecipeExtractor();
    const { server } = await setup(extractor);
    await request(server.app)
      .post("/recipes/extract")
      .send({ url: "https://recipes.example.com/bread" })
      .expect(401);
    expect(urls).toEqual([]);
  });

  it.each([
    {},
    { url: "bread" },
    { url: "http://localhost:3002/" },
    { url: "http://127.0.0.1:3002/" },
    { url: 3 },
  ])("refuses %j without asking for it", async (body) => {
    const { extractor, urls } = fakeRecipeExtractor();
    const { extract } = await setup(extractor);
    await extract(body).expect(400);
    expect(urls).toEqual([]);
  });

  it.each([
    ["no_recipe", 422],
    ["unavailable", 502],
    ["invalid_output", 502],
    ["timeout", 504],
  ] as const)("answers %s with %i and the reason in words", async (reason, status) => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const { extract } = await setup({
      extract: async () => {
        throw new RecipeExtractorError(reason, `It was ${reason}.`);
      },
    });
    const res = await extract({ url: "https://recipes.example.com/bread" }).expect(status);
    expect(res.body).toEqual({ error: `It was ${reason}.` });
  });

  it("is reached through the API the web app uses", async () => {
    const { server, ada } = await setup(fakeRecipeExtractor().extractor);
    const jar = new Map(
      ada.cookie.split("; ").map((pair): [string, string] => {
        const eq = pair.indexOf("=");
        return [pair.slice(0, eq), pair.slice(eq + 1)];
      }),
    );
    const api = createUserServerApi({
      server: ISSUER,
      clientId: CLIENT_ID,
      transport: testTransport(server, jar),
      userId: ada.user.user_id,
    });
    expect(await api.extractRecipe({ url: "https://recipes.example.com/bread" })).toMatchObject({
      ok: true,
      value: { recipe: { title: "Banana Bread" } },
    });
    expect(await api.extractRecipe({ url: "https://recipes.example.com/nothing" })).toEqual({
      ok: false,
      status: 422,
      error: "No recipe was found on that page.",
    });
  });
});

describe("a client that goes away", () => {
  it("stops the page being read", async () => {
    let started!: () => void;
    const reading = new Promise<void>((resolve) => (started = resolve));
    let signal: AbortSignal | undefined;
    const extractor: RecipeExtractor = {
      extract(_url, given) {
        signal = given;
        started();
        return new Promise(() => {});
      },
    };
    const { server, ada } = await setup(extractor);
    const http = createServer(server.app);
    await new Promise<void>((resolve) => http.listen(0, "127.0.0.1", resolve));
    try {
      const address = http.address();
      if (address === null || typeof address === "string")
        throw new Error("Not listening on a port");
      const { port } = address;
      const controller = new AbortController();
      const asked = fetch(`http://127.0.0.1:${port}/recipes/extract`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Cookie: ada.cookie,
          Origin: "https://app.example.com",
        },
        body: JSON.stringify({ url: "https://recipes.example.com/bread" }),
        signal: controller.signal,
      }).catch(() => undefined);
      await reading;
      expect(signal?.aborted).toBe(false);
      controller.abort();
      await asked;
      await vi.waitFor(() => expect(signal?.aborted).toBe(true));
    } finally {
      http.closeAllConnections();
      await new Promise((resolve) => http.close(resolve));
    }
  });
});

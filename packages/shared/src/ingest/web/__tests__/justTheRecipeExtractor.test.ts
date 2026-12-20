import { describe, expect, it, vi } from "vitest";
import { createJustTheRecipeExtractor, JUST_THE_RECIPE_URL } from "../justTheRecipeExtractor.ts";
import { RecipeExtractorError } from "../recipeExtractor.ts";

const PAGE = "https://www.example.com/bread?a=1&b=2";

const ANSWER = {
  version: "1.0.0",
  name: "Banana Bread",
  sourceUrl: PAGE,
  ingredients: [
    {
      name: "2 cups flour",
      quantities: [{ start: 0, end: 1, value: 2, unit: 0, plurality_dependents: [] }],
      units: [{ start: 2, end: 6, id: "cup", display_type: "name", item: 0 }],
      sizes: [],
      type: "default",
    },
  ],
  instructions: [{ type: "step", text: "Bake." }],
};

const answering = (response: () => Response) => vi.fn<typeof fetch>(async () => response());

/** The error `extract` rejects with. */
async function failure(fetchStub: typeof fetch, timeoutMs?: number): Promise<RecipeExtractorError> {
  const extractor = createJustTheRecipeExtractor({
    fetch: fetchStub,
    ...(timeoutMs !== undefined && { timeoutMs }),
  });
  const error: unknown = await extractor.extract(PAGE).then(
    () => undefined,
    (e: unknown) => e,
  );
  if (!(error instanceof RecipeExtractorError)) throw new Error("expected a RecipeExtractorError");
  return error;
}

/** A fetch that only settles when its signal aborts. */
const hangingFetch: typeof fetch = (_input, init) =>
  new Promise((_resolve, reject) => {
    init?.signal?.addEventListener("abort", () => reject(new DOMException("Aborted")));
  });

describe("createJustTheRecipeExtractor", () => {
  it("sends the page's address, escaped, and answers with a candidate", async () => {
    const fetchStub = answering(() => Response.json(ANSWER));
    const recipe = await createJustTheRecipeExtractor({ fetch: fetchStub }).extract(PAGE);
    expect(recipe).toMatchObject({
      title: "Banana Bread",
      source_url: PAGE,
      ingredient_lines: [{ quantity: 2, unit: "cup", name: "flour" }],
      steps: ["Bake."],
    });
    const asked = new URL(String(fetchStub.mock.calls[0]?.[0]));
    expect(asked.origin + asked.pathname).toBe(JUST_THE_RECIPE_URL);
    expect([...asked.searchParams]).toEqual([["url", PAGE]]);
  });

  it("asks at another address when given one, and never with cookies or a referrer", async () => {
    const fetchStub = answering(() => Response.json(ANSWER));
    await createJustTheRecipeExtractor({ fetch: fetchStub, endpoint: "/relay" }).extract(PAGE);
    const [asked, init] = fetchStub.mock.calls[0] ?? [];
    expect(asked).toBe(`/relay?${new URLSearchParams({ url: PAGE })}`);
    expect(init).toMatchObject({ credentials: "omit", referrerPolicy: "no-referrer" });
  });

  it("reads its JSON whatever content type it gives", async () => {
    const fetchStub = answering(
      () => new Response(JSON.stringify(ANSWER), { headers: { "Content-Type": "text/plain" } }),
    );
    const recipe = await createJustTheRecipeExtractor({ fetch: fetchStub }).extract(PAGE);
    expect(recipe.title).toBe("Banana Bread");
  });

  it.each([404, 400])("says there is no recipe when it answers %i", async (status) => {
    const error = await failure(answering(() => new Response("Unable to find…", { status })));
    expect(error.reason).toBe("no_recipe");
  });

  it("says there is no recipe when it finds neither ingredients nor steps", async () => {
    const error = await failure(answering(() => Response.json({ name: "About us" })));
    expect(error.reason).toBe("no_recipe");
  });

  it("is unavailable when it answers with an error, or not at all", async () => {
    const broken = await failure(answering(() => new Response("oops", { status: 500 })));
    expect(broken).toMatchObject({ reason: "unavailable" });
    expect(broken.message).toContain("500");
    const gone = await failure(vi.fn<typeof fetch>().mockRejectedValue(new TypeError("no route")));
    expect(gone.reason).toBe("unavailable");
  });

  it("refuses an answer that is not JSON, or not the shape it knows", async () => {
    const html = await failure(answering(() => new Response("<html>")));
    expect(html.reason).toBe("invalid_output");
    const changed = await failure(answering(() => Response.json({ title: "Bread" })));
    expect(changed.reason).toBe("invalid_output");
  });

  it("gives up after the time limit", async () => {
    expect((await failure(hangingFetch, 5)).reason).toBe("timeout");
  });

  it("hands back the caller's own reason when the caller gives up", async () => {
    const controller = new AbortController();
    const asking = createJustTheRecipeExtractor({ fetch: hangingFetch }).extract(
      PAGE,
      controller.signal,
    );
    controller.abort(new Error("closed"));
    await expect(asking).rejects.toThrow("closed");
  });
});

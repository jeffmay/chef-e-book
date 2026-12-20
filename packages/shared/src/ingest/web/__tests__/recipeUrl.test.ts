import { type } from "arktype";
import { describe, expect, it } from "vitest";
import { MAX_RECIPE_URL_LENGTH, parseRecipeUrl, RecipeUrl } from "../recipeUrl.ts";

describe("parseRecipeUrl", () => {
  it("keeps a page's address, dropping only the fragment", () => {
    expect(parseRecipeUrl(" https://www.example.com/r/1?print=yes#recipe ")).toBe(
      "https://www.example.com/r/1?print=yes",
    );
    expect(parseRecipeUrl("http://example.com/r")).toBe("http://example.com/r");
  });

  it("adds https:// when it was left out", () => {
    expect(parseRecipeUrl("www.example.com/bread")).toBe("https://www.example.com/bread");
  });

  it.each([
    ["nothing", "  "],
    ["words", "banana bread"],
    ["one word", "bread"],
    ["another kind of address", "ftp://example.com/r"],
    ["a script", "javascript:alert(1)"],
    ["a file", "file:///etc/hosts.txt"],
    ["this machine", "http://localhost:3001/ai/status"],
    ["a password in it", "https://ada:secret@example.com/r"],
    ["too long an address", `https://example.com/${"a".repeat(MAX_RECIPE_URL_LENGTH)}`],
  ])("refuses %s", (_what, text) => {
    expect(parseRecipeUrl(text)).toBeUndefined();
  });
});

describe("parseRecipeUrl and this machine", () => {
  it.each([
    "localhost",
    "http://LOCALHOST:5173/recipes",
    "http://localhost./r",
    "http://app.localhost/r",
    "http://app.localhost./r",
    "http://localhost.localdomain/r",
    "127.0.0.1",
    "http://127.0.0.1:3001/ai/status",
    "http://127.8.9.10/r",
    "http://127.1/r",
    "http://2130706433/r",
    "http://0x7f.0.0.1/r",
    "http://0.0.0.0:5173/r",
    "http://[::1]:3001/r",
    "http://[::ffff:127.0.0.1]/r",
  ])("refuses %s", (address) => {
    expect(parseRecipeUrl(address)).toBeUndefined();
  });

  it.each([
    "https://localhost.example.com/r",
    "https://mylocalhost.com/r",
    "https://127.example.com/r",
    "https://example.com/localhost/127.0.0.1",
  ])("keeps %s, which only looks like it", (address) => {
    expect(parseRecipeUrl(address)).toBe(address);
  });
});

describe("RecipeUrl", () => {
  it("normalizes a good address and says what is wrong with a bad one", () => {
    expect(RecipeUrl.type("example.com/r#top")).toBe("https://example.com/r");
    const bad = RecipeUrl.type("bread");
    if (!(bad instanceof type.errors)) throw new Error("expected an error");
    expect(bad.summary).toContain("a web page address");
  });
});

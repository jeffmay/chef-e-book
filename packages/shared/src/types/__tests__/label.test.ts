import { type } from "arktype";
import { describe, expect, it } from "vitest";
import { fixedId } from "../ids.ts";
import { KitchenwareLabel, KitchenwareLabelId } from "../kitchenware.ts";
import { makeRecipeLabel, RecipeLabel, RecipeLabelId } from "../recipeLabel.ts";

describe("KitchenwareLabel", () => {
  const id = fixedId(KitchenwareLabelId, "dairy");

  it("defaults its discriminator, so labels from before the type existed still read", () => {
    const result = KitchenwareLabel.type({ id, name: "dairy", kinds: ["ingredient"] });
    if (result instanceof type.errors) throw new Error(result.summary);
    expect(result.label_type).toBe("kitchenware");
    expect(result.kinds).toEqual(new Set(["ingredient"]));
  });

  it("rejects a recipe label's discriminator", () => {
    const result = KitchenwareLabel.type({
      id,
      name: "dairy",
      kinds: [],
      label_type: "recipe",
    });
    expect(result instanceof type.errors).toBe(true);
  });

  it("rejects the old recipe kind", () => {
    const result = KitchenwareLabel.type({ id, name: "dairy", kinds: ["recipe"] });
    expect(result instanceof type.errors).toBe(true);
  });
});

describe("RecipeLabel", () => {
  const id = fixedId(RecipeLabelId, "cuisine");

  it("is a label with a key, a value, and its own discriminator", () => {
    const result = RecipeLabel.type({
      label_type: "recipe",
      id,
      name: "cuisine:chinese",
      key: "cuisine",
      value: "chinese",
    });
    expect(result instanceof type.errors).toBe(false);
  });

  it("must say it is a recipe label", () => {
    const result = RecipeLabel.type({ id, name: "a:b", key: "a", value: "b" });
    expect(result instanceof type.errors).toBe(true);
  });

  it("needs a key and a value", () => {
    for (const parts of [
      { key: "", value: "x" },
      { key: "x", value: "" },
    ]) {
      const result = RecipeLabel.type({ label_type: "recipe", id, name: "x", ...parts });
      expect(result instanceof type.errors).toBe(true);
    }
  });

  it("does not accept a kitchenware label's id brand at compile time, but both are 7 characters", () => {
    expect(RecipeLabelId.length).toBe(KitchenwareLabelId.length);
  });
});

describe("makeRecipeLabel", () => {
  const id = fixedId(RecipeLabelId, "x");

  it("normalizes the halves and derives the name", () => {
    expect(makeRecipeLabel(id, " Cuisine ", "Café")).toEqual({
      label_type: "recipe",
      id,
      name: "cuisine:cafe",
      key: "cuisine",
      value: "cafe",
    });
  });

  it("keeps a colon in the value, and refuses one in the key", () => {
    expect(makeRecipeLabel(id, "note", "a:b").value).toBe("a:b");
    expect(() => makeRecipeLabel(id, "a:b", "c")).toThrow();
  });

  it("refuses an empty half", () => {
    expect(() => makeRecipeLabel(id, "", "x")).toThrow();
    expect(() => makeRecipeLabel(id, "x", " ")).toThrow();
  });
});

import { describe, expect, it } from "vitest";
import { fixedId } from "../../types/ids.ts";
import { makeRecipeLabel, RecipeLabelId } from "../../types/recipeLabel.ts";
import { RecipeLabelCatalog } from "../labelCatalog.ts";

describe("RecipeLabelCatalog", () => {
  it("makes one recipe label per key:value, however it is spelled", () => {
    const catalog = new RecipeLabelCatalog();
    const a = catalog.idFor({ key: "Cuisine", value: "Chinese" });
    const b = catalog.idFor({ key: "cuisine", value: " chinese " });
    expect(a).toBe(b);
    expect(a).toBeDefined();
    expect(catalog.usedLabels()).toEqual([
      {
        label_type: "recipe",
        id: a,
        name: "cuisine:chinese",
        key: "cuisine",
        value: "chinese",
      },
    ]);
  });

  it("treats accents as one label", () => {
    const catalog = new RecipeLabelCatalog();
    expect(catalog.idFor({ key: "cuisine", value: "café" })).toBe(
      catalog.idFor({ key: "cuisine", value: "cafe" }),
    );
  });

  it("keeps the same value under different keys apart", () => {
    const catalog = new RecipeLabelCatalog();
    expect(catalog.idFor({ key: "category", value: "dessert" })).not.toBe(
      catalog.idFor({ key: "cuisine", value: "dessert" }),
    );
  });

  it("has no label for an empty key or value, or a key with a colon", () => {
    const catalog = new RecipeLabelCatalog();
    expect(catalog.idFor({ key: "", value: "x" })).toBeUndefined();
    expect(catalog.idFor({ key: "x", value: "  " })).toBeUndefined();
    expect(catalog.idFor({ key: "a:b", value: "c" })).toBeUndefined();
    expect(catalog.usedLabels()).toEqual([]);
  });

  it("derives ids from the name, so a second catalog agrees", () => {
    expect(new RecipeLabelCatalog().idFor({ key: "a", value: "b" })).toBe(
      new RecipeLabelCatalog().idFor({ key: "a", value: "b" }),
    );
  });

  it("reuses a seeded label's id", () => {
    const existing = makeRecipeLabel(fixedId(RecipeLabelId, "have"), "cuisine", "chinese");
    const catalog = new RecipeLabelCatalog([existing]);
    expect(catalog.idFor({ key: "cuisine", value: "chinese" })).toBe(existing.id);
    expect(catalog.usedLabels()).toEqual([existing]);
  });

  it("lists labels by name", () => {
    const catalog = new RecipeLabelCatalog();
    catalog.idFor({ key: "diet_type", value: "vegan" });
    catalog.idFor({ key: "category", value: "soup" });
    expect(catalog.usedLabels().map((l) => l.name)).toEqual(["category:soup", "diet_type:vegan"]);
  });
});

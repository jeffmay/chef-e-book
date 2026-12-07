import { describe, expect, it } from "vitest";
import { label } from "../../export/__tests__/fixtures.ts";
import { fixedId } from "../../types/ids.ts";
import { KitchenwareLabelId } from "../../types/kitchenware.ts";
import { LabelCatalog } from "../labelCatalog.ts";

describe("LabelCatalog", () => {
  it("makes one recipe label per key:value, however it is spelled", () => {
    const catalog = new LabelCatalog();
    const a = catalog.idFor({ key: "Cuisine", value: "Chinese" });
    const b = catalog.idFor({ key: "cuisine", value: " chinese " });
    expect(a).toBe(b);
    expect(catalog.usedLabels()).toEqual([
      { id: a, name: "cuisine:chinese", kinds: new Set(["recipe"]) },
    ]);
  });

  it("keeps the same value under different keys apart", () => {
    const catalog = new LabelCatalog();
    expect(catalog.idFor({ key: "category", value: "dessert" })).not.toBe(
      catalog.idFor({ key: "cuisine", value: "dessert" }),
    );
  });

  it("has no label for an empty key or value", () => {
    const catalog = new LabelCatalog();
    expect(catalog.idFor({ key: "", value: "x" })).toBeUndefined();
    expect(catalog.idFor({ key: "x", value: "  " })).toBeUndefined();
    expect(catalog.usedLabels()).toEqual([]);
  });

  it("derives ids from the name, so a second catalog agrees", () => {
    expect(new LabelCatalog().idFor({ key: "a", value: "b" })).toBe(
      new LabelCatalog().idFor({ key: "a", value: "b" }),
    );
  });

  it("reuses a seeded label's id and adds the recipe kind to it", () => {
    const existing = label(fixedId(KitchenwareLabelId, "have"), "cuisine:chinese");
    const catalog = new LabelCatalog([existing]);
    expect(catalog.idFor({ key: "cuisine", value: "chinese" })).toBe(existing.id);
    expect(catalog.usedLabels()[0]?.kinds).toEqual(new Set(["ingredient", "recipe"]));
  });

  it("lists labels by name", () => {
    const catalog = new LabelCatalog();
    catalog.idFor({ key: "diet_type", value: "vegan" });
    catalog.idFor({ key: "category", value: "soup" });
    expect(catalog.usedLabels().map((l) => l.name)).toEqual(["category:soup", "diet_type:vegan"]);
  });
});

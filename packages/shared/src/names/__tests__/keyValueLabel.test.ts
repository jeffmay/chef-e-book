import { describe, expect, it } from "vitest";
import { recipeLabelName, parseKeyValueLabelName } from "../keyValueLabel.ts";

describe("recipeLabelName", () => {
  it("joins a normalized key and value", () => {
    expect(recipeLabelName("Cuisine", "  Chinese ")).toBe("cuisine:chinese");
    expect(recipeLabelName("diet_type", "Gluten  Free")).toBe("diet_type:gluten free");
  });

  it("refuses an empty half or a key with a colon", () => {
    expect(() => recipeLabelName("", "x")).toThrow();
    expect(() => recipeLabelName("x", " ")).toThrow();
    expect(() => recipeLabelName("a:b", "x")).toThrow();
  });

  it("allows a colon in the value", () => {
    expect(recipeLabelName("note", "a:b")).toBe("note:a:b");
  });
});

describe("parseKeyValueLabelName", () => {
  it("splits on the first colon", () => {
    expect(parseKeyValueLabelName("cuisine:chinese")).toEqual({ key: "cuisine", value: "chinese" });
    expect(parseKeyValueLabelName("Note: a:b")).toEqual({ key: "note", value: "a:b" });
  });

  it("folds accents, matching every other label name", () => {
    expect(parseKeyValueLabelName("Cuisine:Café")).toEqual({ key: "cuisine", value: "cafe" });
    expect(recipeLabelName("cuisine", "café")).toBe(recipeLabelName("cuisine", "cafe"));
  });

  it("round-trips what recipeLabelName makes", () => {
    const name = recipeLabelName("category", "Side Dish");
    expect(parseKeyValueLabelName(name)).toEqual({ key: "category", value: "side dish" });
  });

  it.each(["dairy", ":value", "key:", "key:  ", ""])("%j is not a key:value label", (name) => {
    expect(parseKeyValueLabelName(name)).toBeUndefined();
  });
});

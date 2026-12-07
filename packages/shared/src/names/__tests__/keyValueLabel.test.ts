import { describe, expect, it } from "vitest";
import { keyValueLabelName, parseKeyValueLabelName } from "../keyValueLabel.ts";

describe("keyValueLabelName", () => {
  it("joins a normalized key and value", () => {
    expect(keyValueLabelName("Cuisine", "  Chinese ")).toBe("cuisine:chinese");
    expect(keyValueLabelName("diet_type", "Gluten  Free")).toBe("diet_type:gluten free");
  });

  it("refuses an empty half or a key with a colon", () => {
    expect(() => keyValueLabelName("", "x")).toThrow();
    expect(() => keyValueLabelName("x", " ")).toThrow();
    expect(() => keyValueLabelName("a:b", "x")).toThrow();
  });

  it("allows a colon in the value", () => {
    expect(keyValueLabelName("note", "a:b")).toBe("note:a:b");
  });
});

describe("parseKeyValueLabelName", () => {
  it("splits on the first colon", () => {
    expect(parseKeyValueLabelName("cuisine:chinese")).toEqual({ key: "cuisine", value: "chinese" });
    expect(parseKeyValueLabelName("Note: a:b")).toEqual({ key: "note", value: "a:b" });
  });

  it("does not fold accents, matching every other label name", () => {
    expect(parseKeyValueLabelName("cuisine:café")).toEqual({ key: "cuisine", value: "café" });
    expect(keyValueLabelName("cuisine", "café")).not.toBe(keyValueLabelName("cuisine", "cafe"));
  });

  it("round-trips what keyValueLabelName makes", () => {
    const name = keyValueLabelName("category", "Side Dish");
    expect(parseKeyValueLabelName(name)).toEqual({ key: "category", value: "side dish" });
  });

  it.each(["dairy", ":value", "key:", "key:  ", ""])("%j is not a key:value label", (name) => {
    expect(parseKeyValueLabelName(name)).toBeUndefined();
  });
});

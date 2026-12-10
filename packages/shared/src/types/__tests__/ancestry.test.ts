import { describe, expect, it } from "vitest";
import { wouldCreateParentLoop } from "../ancestry.ts";

const parents = new Map([
  ["cheddar", "cheese"],
  ["cheese", "dairy"],
  ["a", "b"],
  ["b", "a"],
]);
const parentOf = (id: string) => parents.get(id);

describe("wouldCreateParentLoop", () => {
  it.each([
    ["itself", "cheese", "cheese"],
    ["a child", "cheese", "cheddar"],
    ["a grandchild", "dairy", "cheddar"],
  ])("refuses a parent that is %s", (_what, id, newParent) => {
    expect(wouldCreateParentLoop(parentOf, id, newParent)).toBe(true);
  });

  it("allows an unrelated or higher parent", () => {
    expect(wouldCreateParentLoop(parentOf, "cheddar", "dairy")).toBe(false);
    expect(wouldCreateParentLoop(parentOf, "dairy", "food")).toBe(false);
  });

  it("ends on a loop that does not pass through the id", () => {
    expect(wouldCreateParentLoop(parentOf, "cheese", "a")).toBe(false);
  });
});

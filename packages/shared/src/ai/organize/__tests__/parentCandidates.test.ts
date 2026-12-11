import { describe, expect, it } from "vitest";
import { isBroaderName, parentCandidates } from "../parentCandidates.ts";

const entry = (name: string) => ({ id: name, name });
const names = (target: string, ...pool: string[]) =>
  parentCandidates(entry(target), pool.map(entry)).map((c) => c.name);

describe("isBroaderName", () => {
  it("accepts a name made of some of the child's words, whatever their number", () => {
    expect(isBroaderName("Cheese", "Shredded Cheddar Cheese")).toBe(true);
    expect(isBroaderName("Eggs", "Egg Yolk")).toBe(true);
  });

  it("rejects a sibling and a narrower name", () => {
    expect(isBroaderName("White Sugar", "Packed Brown Sugar")).toBe(false);
    expect(isBroaderName("Cheddar Cheese", "Cheese")).toBe(false);
  });
});

describe("parentCandidates", () => {
  it("offers broader names first, most specific first", () => {
    expect(names("Shredded Cheddar Cheese", "Cheese", "Flour", "Cheddar Cheese")).toEqual([
      "Cheddar Cheese",
      "Cheese",
    ]);
  });

  it("offers names ending in the same word, whatever their number", () => {
    expect(names("Red Onion", "White Onions", "Onion Powder")).toEqual(["White Onions"]);
  });

  it("reads past punctuation", () => {
    expect(names("Fresh Parsley, for garnish", "Parsley")).toEqual(["Parsley"]);
  });

  it("leaves out the target itself, its other spellings, and kinds of it", () => {
    expect(names("Cheese", "Cheese", "cheeses", "Cheddar Cheese", "Cream Cheese")).toEqual([]);
  });

  it("keeps no more than the limit", () => {
    const pool = ["a Salt", "b Salt", "c Salt"].map(entry);

    expect(parentCandidates(entry("d Salt"), pool, 2)).toEqual(pool.slice(0, 2));
  });
});

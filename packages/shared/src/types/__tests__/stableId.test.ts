import { describe, expect, it } from "vitest";
import { stableId, IdCompanion } from "../ids.ts";

const TestId = IdCompanion("TestId", 12);

describe("stableId", () => {
  it("gives the same id for the same seed", () => {
    expect(stableId(TestId, "ingredient|egg")).toBe(stableId(TestId, "ingredient|egg"));
  });

  it("gives different ids for different seeds", () => {
    const ids = new Set(Array.from({ length: 2000 }, (_, i) => stableId(TestId, `seed-${i}`)));
    expect(ids.size).toBe(2000);
    expect(stableId(TestId, "a")).not.toBe(stableId(TestId, "b"));
  });

  it("has the companion's length and only letters and digits", () => {
    const id = stableId(TestId, "anything");
    expect(id).toHaveLength(12);
    expect(id).toMatch(/^[0-9A-Za-z]{12}$/);
    expect(stableId(IdCompanion("Short", 7), "anything")).toHaveLength(7);
  });

  it("does not depend on an empty seed being special", () => {
    expect(stableId(TestId, "")).toHaveLength(12);
  });
});

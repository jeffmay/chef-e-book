import { describe, expect, it } from "vitest";
import { organizeIngredients } from "../../ai/prompts/organizeIngredients.ts";
import { fakeRunner, organizeEveryItem } from "../fakeAiRunner.ts";

describe("organizeEveryItem", () => {
  it("puts each ingredient it is asked about under its first candidate", async () => {
    const { runner } = fakeRunner(organizeEveryItem);

    const result = await organizeIngredients(runner, [
      {
        id: "cheddar",
        name: "Smoked Cheddar Cheese",
        candidates: [{ id: "cheese", name: "Cheese" }],
      },
      {
        id: "brie",
        name: "Soft Brie Cheese",
        candidates: [{ id: "cheese", name: "Cheese" }],
      },
    ]);

    expect(result).toEqual({
      suggestions: [
        { item_id: "cheddar", decision: "existing", parent_id: "cheese" },
        { item_id: "brie", decision: "existing", parent_id: "cheese" },
      ],
      skipped: [],
    });
  });
});

import { describe, expect, it } from "vitest";
import { mentionsEquipment } from "../prompts/mentionsEquipment.ts";

describe("mentionsEquipment", () => {
  it.each([
    ["Preheat the oven to 400 degrees.", "Oven"],
    ["Bake until golden.", "Oven"],
    ["Roasts in an hour.", "Oven"],
    ["Fry in a large frying pan.", "Skillet"],
    ["Heat two skillets.", "Skillet"],
    ["Chop with sharp knives.", "Knife"],
    ["Cook on the stovetop.", "Stove"],
  ])("finds the equipment in %j", (text, name) => {
    expect(mentionsEquipment(text, name)).toBe(true);
  });

  it.each([
    ["Grease cookie sheets.", "Skillet"],
    ["Chill two cookie sheets.", "Blender"],
    ["Cover dough with plastic wrap.", "Knife"],
    ["Whisk in the baking soda.", "Oven"],
    ["Toss with roasted, salted seeds.", "Oven"],
    ["Add to the butter mixture.", "Mixer"],
    ["Serve.", ""],
  ])("does not find it in %j", (text, name) => {
    expect(mentionsEquipment(text, name)).toBe(false);
  });
});

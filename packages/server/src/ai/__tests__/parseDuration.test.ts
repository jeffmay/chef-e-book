import { describe, expect, it } from "vitest";
import { parseDurationSeconds } from "../prompts/parseDuration.ts";

describe("parseDurationSeconds", () => {
  it.each([
    ["Saute for 5 minutes.", 300],
    ["Cream for 3-4 min until fluffy.", 240],
    ["Bake for 25 to 30 minutes.", 1800],
    ["Simmer 1 hour 30 minutes.", 5400],
    ["Chill for 1 1/2 hours.", 5400],
    ["Rest for 1½ hours.", 5400],
    ["Cook for an hour and 15 minutes.", 4500],
    ["Blend for 30 seconds.", 30],
    ["Give it a 10-minute rest.", 600],
    ["Fry 2 minutes, then 5 minutes more.", 120],
    ["Chill for at least one hour.", 3600],
    ["Rest five minutes.", 300],
    ["Cook for fourteen minutes.", 840],
    ["Simmer forty-five minutes.", 2700],
    ["Bake one to two hours.", 7200],
    ["Let rise for half an hour.", 1800],
    ["Chill a half hour.", 1800],
    ["Braise for an hour and a half.", 5400],
    ["Braise for one and a half hours.", 5400],
    ["Braise for 1 and a half hours.", 5400],
  ])("reads %j", (text, seconds) => {
    expect(parseDurationSeconds(text)).toBe(seconds);
  });

  it.each([
    "Preheat the oven to 350 degrees F.",
    "Use a 9 inch tin.",
    "Add 2 mint leaves.",
    "Refrigerate overnight.",
    "Roll out one second sheet.",
    "Cut one in half and set aside for a while.",
  ])("finds no time in %j", (text) => {
    expect(parseDurationSeconds(text)).toBeUndefined();
  });
});

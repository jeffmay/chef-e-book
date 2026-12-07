import { describe, expect, it } from "vitest";
import { decodeHtmlEntities, parseIsoDurationSeconds, splitList } from "../ingestText.ts";

describe("decodeHtmlEntities", () => {
  it("decodes decimal, hex and common named entities", () => {
    expect(decodeHtmlEntities("don&#39;t &#x27;stop&#x27; &amp; go &quot;now&quot;")).toBe(
      "don't 'stop' & go \"now\"",
    );
    expect(decodeHtmlEntities("a&nbsp;b &frac12; cup")).toBe("a b ½ cup");
  });

  it("leaves unknown or malformed entities exactly as they were", () => {
    expect(decodeHtmlEntities("&bogus; &#99999999999; &")).toBe("&bogus; &#99999999999; &");
  });

  it("decodes once, so a doubled entity is not over-decoded", () => {
    expect(decodeHtmlEntities("&amp;lt;")).toBe("&lt;");
  });
});

describe("parseIsoDurationSeconds", () => {
  it.each([
    ["PT45M", 2700],
    ["PT1H30M", 5400],
    ["PT1470M", 88200],
    ["P1DT2H", 93600],
    ["PT30S", 30],
    ["PT0M", 0],
  ])("reads %s", (text, seconds) => {
    expect(parseIsoDurationSeconds(text)).toBe(seconds);
  });

  it.each(["", "45 minutes", "P", "PT", "P1Y", "1H"])("rejects %j", (text) => {
    expect(parseIsoDurationSeconds(text)).toBeUndefined();
  });
});

describe("splitList", () => {
  it("trims and drops empty items", () => {
    expect(splitList(" Dinner,  Lunch ,, ")).toEqual(["Dinner", "Lunch"]);
    expect(splitList(undefined)).toEqual([]);
  });
});

import { fixedId, ServerUrl, UserId } from "@recipe-book/shared";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  aiServerChoiceKey,
  aiServerOf,
  readAiServerChoice,
  writeAiServerChoice,
} from "../aiServerChoice.ts";

const ADA = fixedId(UserId, "ada");
const BOB = fixedId(UserId, "bob");
const ONE = ServerUrl.type.assert("https://one.example.com");
const TWO = ServerUrl.type.assert("https://two.example.com");
const GONE = ServerUrl.type.assert("https://gone.example.com");

beforeEach(() => localStorage.clear());

describe("the stored AI server choice", () => {
  it("is each user's own", () => {
    writeAiServerChoice(ADA, { server: ONE });
    writeAiServerChoice(BOB, { server: null });

    expect(readAiServerChoice(ADA)).toEqual({ server: ONE });
    expect(readAiServerChoice(BOB)).toEqual({ server: null });
  });

  it("is nothing before a choice, or when what is stored is not one", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    expect(readAiServerChoice(ADA)).toBeUndefined();

    localStorage.setItem(aiServerChoiceKey(ADA), JSON.stringify({ server: "not a server" }));

    expect(readAiServerChoice(ADA)).toBeUndefined();
    expect(warn).toHaveBeenCalledOnce();
    warn.mockRestore();
  });
});

describe("aiServerOf", () => {
  it("is the chosen server, else the first linked one", () => {
    expect(aiServerOf(undefined, [ONE, TWO])).toBe(ONE);
    expect(aiServerOf({ server: TWO }, [ONE, TWO])).toBe(TWO);
    // Unlinked since it was chosen
    expect(aiServerOf({ server: GONE }, [ONE, TWO])).toBe(ONE);
    expect(aiServerOf(undefined, [])).toBeUndefined();
  });

  it("is none when none was chosen on purpose", () => {
    expect(aiServerOf({ server: null }, [ONE, TWO])).toBeUndefined();
  });
});

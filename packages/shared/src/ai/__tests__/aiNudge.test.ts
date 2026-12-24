import { type } from "arktype";
import { describe, expect, it } from "vitest";
import { NUDGE_MAX_AGE_MS, nudgeKey, NudgeUrl, signNudge, verifyNudge } from "../aiNudge.ts";

const NOW = 1_800_000_000_000;
const KEY = nudgeKey("aiw_secret");

describe("a nudge's signature", () => {
  it("is accepted from the same secret, near the time it was made", () => {
    const header = signNudge(KEY, NOW);

    expect(verifyNudge(header, KEY, NOW)).toBe(true);
    expect(verifyNudge(header, KEY, NOW + NUDGE_MAX_AGE_MS)).toBe(true);
    expect(verifyNudge(header, KEY, NOW - NUDGE_MAX_AGE_MS)).toBe(true);
  });

  it("is refused from another secret, at another time, or when changed", () => {
    const header = signNudge(KEY, NOW);

    expect(verifyNudge(header, nudgeKey("aiw_other"), NOW)).toBe(false);
    expect(verifyNudge(header, KEY, NOW + NUDGE_MAX_AGE_MS + 1)).toBe(false);
    expect(verifyNudge(header.replace(`t=${NOW}`, `t=${NOW + 1}`), KEY, NOW)).toBe(false);
    expect(verifyNudge(`t=${NOW},v1=${"0".repeat(64)}`, KEY, NOW)).toBe(false);
    expect(verifyNudge("", KEY, NOW)).toBe(false);
    expect(verifyNudge("t=1,v1=abc", KEY, 1)).toBe(false);
  });
});

describe("NudgeUrl", () => {
  it.each(["https://attic.example.ts.net/", "http://localhost:8787", "http://127.0.0.1:8787/"])(
    "takes %s",
    (url) => expect(NudgeUrl(url)).toBe(url),
  );

  it.each(["http://attic.local/", "ftp://attic.local/", "attic"])("refuses %s", (url) => {
    expect(NudgeUrl(url)).toBeInstanceOf(type.errors);
  });
});

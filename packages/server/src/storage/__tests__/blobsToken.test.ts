import { describe, expect, it } from "vitest";
import { blobsTokenFrom } from "../blobsToken.ts";

describe("blobsTokenFrom", () => {
  it("is the token when one is set, and nothing when it is unset or empty", () => {
    expect(blobsTokenFrom({ NETLIFY_BLOBS_TOKEN: "abc" })).toBe("abc");
    expect(blobsTokenFrom({ NETLIFY_BLOBS_TOKEN: "" })).toBeUndefined();
    expect(blobsTokenFrom({})).toBeUndefined();
  });
});

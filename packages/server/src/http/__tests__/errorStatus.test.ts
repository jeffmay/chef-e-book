import { describe, expect, it } from "vitest";
import { errorStatus } from "../errorStatus.ts";

describe("errorStatus", () => {
  it("keeps a status the server answers with", () => {
    for (const status of [400, 401, 403, 404, 409, 429, 502, 503, 504]) {
      expect(errorStatus(status)).toBe(status);
    }
  });

  it("answers 500 for anything else", () => {
    expect(errorStatus(200)).toBe(500);
    expect(errorStatus(418)).toBe(500);
    expect(errorStatus(Number.NaN)).toBe(500);
  });
});

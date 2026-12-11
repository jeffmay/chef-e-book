import { type } from "arktype";
import { describe, expect, it } from "vitest";
import { normalizeServerUrl, ServerUrl, SyncFailure, Username } from "../account.ts";

describe("ServerUrl", () => {
  it("normalizes to origin and path without a trailing slash", () => {
    expect(ServerUrl.type("https://Sync.Example.com/")).toBe("https://sync.example.com");
    expect(ServerUrl.type(" https://example.com:8443/chefe// ")).toBe(
      "https://example.com:8443/chefe",
    );
    expect(ServerUrl.type("http://localhost:3001")).toBe("http://localhost:3001");
  });

  it("refuses other protocols, credentials, queries and fragments", () => {
    for (const bad of [
      "ftp://example.com",
      "https://user:pw@example.com",
      "https://example.com/?a=1",
      "https://example.com/#x",
      "not a url",
    ]) {
      expect(normalizeServerUrl(bad)).toBeUndefined();
      expect(ServerUrl.type(bad)).toBeInstanceOf(type.errors);
    }
  });
});

describe("Username", () => {
  it("trims, normalizes and lowercases", () => {
    expect(Username.type("  Jeff.May ")).toBe("jeff.may");
    expect(Username.type("ＣＨＥＦ_1")).toBe("chef_1");
  });

  it("refuses names that are too short, too long or use other characters", () => {
    for (const bad of ["ab", "x".repeat(33), "-leading", "has space", "émile"]) {
      expect(Username.type(bad)).toBeInstanceOf(type.errors);
    }
  });
});

describe("SyncFailure", () => {
  it("accepts a failure with a normalized server", () => {
    expect(
      SyncFailure.type({
        failure_id: "f1",
        server: "https://example.com/",
        operation: "sync_book",
        message: "Forbidden",
        failed_at: 1,
      }),
    ).toMatchObject({ server: "https://example.com" });
  });

  it("refuses an unknown operation", () => {
    expect(
      SyncFailure.type({
        failure_id: "f1",
        server: "https://example.com",
        operation: "delete_everything",
        message: "x",
        failed_at: 1,
      }),
    ).toBeInstanceOf(type.errors);
  });
});

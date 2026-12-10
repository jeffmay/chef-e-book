import { describe, expect, it } from "vitest";
import { parseServerConfig } from "../config.ts";

describe("parseServerConfig", () => {
  it("uses the defaults when nothing is set", () => {
    expect(parseServerConfig({})).toMatchObject({ PORT: 3001, STORAGE_ENGINE: "local-file" });
  });

  it("reads the port as a number and keeps the other settings", () => {
    const config = parseServerConfig({
      PORT: "8080",
      STORAGE_ENGINE: "netlify-blobs",
      NETLIFY_PROJECT_ID: "project-1",
    });
    expect(config).toMatchObject({
      PORT: 8080,
      STORAGE_ENGINE: "netlify-blobs",
      NETLIFY_PROJECT_ID: "project-1",
    });
  });

  it.each(["abc", "-1", "65536", "80.5"])("rejects the port %j", (port) => {
    expect(() => parseServerConfig({ PORT: port })).toThrow(/PORT/);
  });

  it("rejects an unknown storage engine", () => {
    expect(() => parseServerConfig({ STORAGE_ENGINE: "s3" })).toThrow(/STORAGE_ENGINE/);
  });
});

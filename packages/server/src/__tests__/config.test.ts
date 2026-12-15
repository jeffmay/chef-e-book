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

  it("trusts only a proxy on this machine with the admin console, unless told otherwise", () => {
    expect(parseServerConfig({}).ADMIN_TRUST_PROXY).toBe("loopback");
    expect(
      parseServerConfig({ ADMIN_TRUST_PROXY: "loopback, 10.0.0.0/8,fd00::/8,192.168.1.4" })
        .ADMIN_TRUST_PROXY,
    ).toBe("loopback, 10.0.0.0/8,fd00::/8,192.168.1.4");
  });

  it.each(["", "everyone", "10.0.0.0/33", "fd00::/129", "10.0.0/8", "10.0.0.0/8/1", "true", "1"])(
    "rejects the admin console proxy %j",
    (value) => {
      expect(() => parseServerConfig({ ADMIN_TRUST_PROXY: value })).toThrow(/ADMIN_TRUST_PROXY/);
    },
  );

  it("rejects an unknown storage engine", () => {
    expect(() => parseServerConfig({ STORAGE_ENGINE: "s3" })).toThrow(/STORAGE_ENGINE/);
  });

  it("defaults the AI settings to a local Ollama", () => {
    expect(parseServerConfig({})).toMatchObject({
      AI_ENGINE: "ollama",
      OLLAMA_URL: "http://localhost:11434",
      OLLAMA_MODEL: "gemma4",
      AI_TIMEOUT_MS: 30000,
      AI_MAX_CONCURRENCY: 1,
      CORS_ORIGINS: "http://localhost:5173",
    });
  });

  it.each([
    ["AI_ENGINE", "openai"],
    ["OLLAMA_URL", "not a url"],
    ["AI_TIMEOUT_MS", "0"],
    ["AI_MAX_CONCURRENCY", "two"],
  ])("rejects an invalid %s", (key, value) => {
    expect(() => parseServerConfig({ [key]: value })).toThrow(key);
  });

  it("defaults the token settings for a local server", () => {
    expect(parseServerConfig({})).toMatchObject({
      PUBLIC_URL: "http://localhost:3001",
      ACCESS_TOKEN_TTL_SECONDS: 3600,
      TOKEN_KEY_ROTATION_DAYS: 90,
    });
  });

  it("normalizes PUBLIC_URL", () => {
    expect(parseServerConfig({ PUBLIC_URL: "https://Sync.Example.com/chefe/" }).PUBLIC_URL).toBe(
      "https://sync.example.com/chefe",
    );
  });

  it.each([
    ["PUBLIC_URL", "ftp://example.com"],
    ["ACCESS_TOKEN_TTL_SECONDS", "0"],
    ["TOKEN_KEY_ROTATION_DAYS", "soon"],
  ])("rejects an invalid %s", (key, value) => {
    expect(() => parseServerConfig({ [key]: value })).toThrow(key);
  });
});

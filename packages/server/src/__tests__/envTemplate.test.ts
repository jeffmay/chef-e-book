import { readFileSync } from "node:fs";
import { parseEnv } from "node:util";
import { describe, expect, it } from "vitest";
import { parseServerConfig, ServerConfig } from "../config.ts";
import { DEV_DATABASE_SETTINGS } from "../dev/devDatabase.ts";

const template = readFileSync(new URL("../../.env.example", import.meta.url), "utf8");

describe(".env.example", () => {
  it("lists every server setting, and nothing else", () => {
    // The template may also list what compose.yaml reads, which is not a server setting
    const composeSettings = new Set<string>(DEV_DATABASE_SETTINGS);
    const listed = [...template.matchAll(/^(?:# )?([A-Z_]+)=/gm)]
      .map((match) => match[1] ?? "")
      .filter((name) => !composeSettings.has(name));

    expect(listed.sort()).toEqual(ServerConfig.props.map((prop) => String(prop.key)).sort());
  });

  it("changes no default when copied as it is", () => {
    expect(parseServerConfig(parseEnv(template))).toEqual(parseServerConfig({}));
  });
});

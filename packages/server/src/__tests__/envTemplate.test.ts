import { readFileSync } from "node:fs";
import { parseEnv } from "node:util";
import { describe, expect, it } from "vitest";
import { parseServerConfig, ServerConfig } from "../config.ts";

const template = readFileSync(new URL("../../.env.example", import.meta.url), "utf8");

describe(".env.example", () => {
  it("lists every server setting, and nothing else", () => {
    const listed = [...template.matchAll(/^(?:# )?([A-Z_]+)=/gm)].map((match) => match[1]);

    expect(listed.sort()).toEqual(ServerConfig.props.map((prop) => String(prop.key)).sort());
  });

  it("changes no default when copied as it is", () => {
    expect(parseServerConfig(parseEnv(template))).toEqual(parseServerConfig({}));
  });
});

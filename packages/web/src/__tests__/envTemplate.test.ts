import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// Not `new URL(…, import.meta.url)`: under jsdom that is not a URL `fs` accepts
const read = (path: string) => readFileSync(join(import.meta.dirname, path), "utf8");

describe(".env.example", () => {
  it("lists every variable the app declares, and nothing else", () => {
    const listed = [...read("../../.env.example").matchAll(/^(?:# )?(VITE_\w+)=/gm)];
    const declared = [...read("../vite.env.d.ts").matchAll(/readonly (VITE_\w+)/g)];

    expect(listed.map((match) => match[1]).sort()).toEqual(
      declared.map((match) => match[1]).sort(),
    );
  });
});

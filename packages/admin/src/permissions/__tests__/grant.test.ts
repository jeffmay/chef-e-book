import { fixedId } from "@recipe-book/shared";
import { describe, expect, it } from "vitest";
import { GroupId, ServerUserId } from "../../types/ids.ts";
import { formatGrant, maxRole, parseGrant, roleAtLeast } from "../grant.ts";

describe("parseGrant", () => {
  it("reads a global grant", () => {
    expect(parseGrant("owner/*")).toEqual({ role: "owner", scope: { kind: "global" } });
  });

  it("reads a group grant", () => {
    expect(parseGrant("manager/group:------family")).toEqual({
      role: "manager",
      scope: { kind: "group", id: fixedId(GroupId, "family") },
    });
  });

  it("reads a server user grant", () => {
    expect(parseGrant("monitor/server_user:aaaaaaaaaaaa")).toEqual({
      role: "monitor",
      scope: { kind: "server_user", id: fixedId(ServerUserId, "aaaaaaaaaaaa") },
    });
  });

  it.each(["ownership/*", "owner", "owner/", "owner/group:", "owner/book:abc", "owner/group:a/b"])(
    "refuses %j",
    (text) => {
      expect(parseGrant(text)).toBeUndefined();
    },
  );

  it("writes what it reads", () => {
    for (const text of [
      "owner/*",
      "maintainer/group:------family",
      "monitor/server_user:abc123def456",
    ]) {
      const grant = parseGrant(text);
      if (grant === undefined) throw new Error(`${text} did not parse`);
      expect(formatGrant(grant)).toBe(text);
    }
  });
});

describe("roles", () => {
  it("ranks monitor < maintainer < manager < owner", () => {
    expect(roleAtLeast("owner", "manager")).toBe(true);
    expect(roleAtLeast("maintainer", "manager")).toBe(false);
    expect(roleAtLeast(undefined, "monitor")).toBe(false);
    expect(maxRole("monitor", "manager")).toBe("manager");
    expect(maxRole(undefined, "monitor")).toBe("monitor");
  });
});

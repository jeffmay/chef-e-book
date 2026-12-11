import { type } from "arktype";
import { describe, expect, it } from "vitest";
import { fixedId } from "../ids.ts";
import { UserId } from "../recipeBook.ts";
import { AccessRequestId, BookAccess, roleCanManage, roleCanWrite } from "../bookAccess.ts";

const owner = fixedId(UserId, "owner");
const asker = fixedId(UserId, "asker");
const requestId = fixedId(AccessRequestId, "req-1");

describe("book roles", () => {
  it("lets owners and editors write, and only owners manage", () => {
    expect(roleCanWrite("owner")).toBe(true);
    expect(roleCanWrite("editor")).toBe(true);
    expect(roleCanWrite("viewer")).toBe(false);
    expect(roleCanManage("owner")).toBe(true);
    expect(roleCanManage("editor")).toBe(false);
    expect(roleCanManage("viewer")).toBe(false);
  });
});

describe("BookAccess", () => {
  it("accepts members and requests", () => {
    const access = {
      members: { [owner]: { role: "owner", added_at: 1 } },
      requests: {
        [requestId]: {
          id: requestId,
          user_id: asker,
          user_name: "Asker",
          role: "viewer",
          requested_at: 2,
        },
      },
      updated_at: 2,
    };
    expect(BookAccess.type(access)).toEqual(access);
  });

  it("refuses an unknown role", () => {
    expect(
      BookAccess.type({
        members: { [owner]: { role: "admin", added_at: 1 } },
        requests: {},
        updated_at: 1,
      }),
    ).toBeInstanceOf(type.errors);
  });
});

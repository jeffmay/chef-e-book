import { describe, expect, it } from "vitest";
import { fixedId } from "../ids.ts";
import { RecipeId, RecipeVersionId } from "../recipe.ts";
import { isActiveSession, isCompletedSession, SessionId, type Session } from "../session.ts";

describe("session type guards", () => {
  const activeSession = {
    id: fixedId(SessionId, "sess-1"),
    recipe_id: fixedId(RecipeId, "recipe-1"),
    recipe_version_id: fixedId(RecipeVersionId, "ver-1"),
    started_at: 1000,
    status: "active",
    item_states: {},
  } as const satisfies Session;

  const completedSession = {
    id: fixedId(SessionId, "sess-2"),
    recipe_id: fixedId(RecipeId, "recipe-1"),
    recipe_version_id: fixedId(RecipeVersionId, "ver-1"),
    started_at: 1000,
    completed_at: 2000,
    status: "completed",
    item_states: {},
  } as const satisfies Session;

  it("isActiveSession identifies active sessions", () => {
    expect(isActiveSession(activeSession)).toBe(true);
    expect(isActiveSession(completedSession)).toBe(false);
  });

  it("isCompletedSession identifies completed sessions", () => {
    expect(isCompletedSession(activeSession)).toBe(false);
    expect(isCompletedSession(completedSession)).toBe(true);
  });
});

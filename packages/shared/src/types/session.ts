import { type } from "arktype";
import { IdCompanion } from "./ids.ts";
import { Fraction, Measurement } from "./measurement.ts";
import { EnumCompanion } from "./enums.ts";
import { Companion } from "./companion.ts";
import { RecipeId, RecipeVersionId, Section, SectionItemId } from "./recipe.ts";

export const ItemState = Companion(
  "ItemState",
  type({
    checked: "boolean",
    "skipped?": "boolean",
    "one_off_quantity?": Measurement.type,
    "notes?": "string",
  }),
);
export type ItemState = typeof ItemState.type.infer;

export const SessionStatus = EnumCompanion("SessionStatus", ["active", "completed"]);
export type SessionStatus = typeof SessionStatus.type.infer;

export const SessionId = IdCompanion("SessionId", 12);
export type SessionId = typeof SessionId.type.infer;

/**
 * How the completion page left a session's recipe: what a later save from the session writes. The
 * items in `skipped_ids` stay in `sections` (so the page can still restore them) and are left out of
 * anything saved.
 */
export const SessionReview = Companion(
  "SessionReview",
  type({
    sections: Section.type.array(),
    skipped_ids: SectionItemId.type.array(),
    estimated_time_seconds: "number >= 0",
    seconds_per_ingredient: "number >= 0",
  }),
);
export type SessionReview = typeof SessionReview.type.infer;

/** The most stars a session can be given; `rating` counts half stars, so it runs to twice this. */
export const MAX_SESSION_STARS = 5;

export const Session = Companion(
  "Session",
  type({
    id: SessionId.type,
    recipe_id: RecipeId.type,
    recipe_version_id: RecipeVersionId.type,
    started_at: "number.epoch",
    "completed_at?": "number.epoch",
    status: SessionStatus.type,
    item_states: type({ "[string]": ItemState.type }),
    "rescale_multiplier?": Fraction.type,
    "rating?": "number",
    "session_notes?": "string",
    "review?": SessionReview.type,
    // An archived session is hidden from the history, but kept.
    "archived_at?": "number.epoch",
  }),
);
export type Session = typeof Session.type.infer;

export function isActiveSession(session: Session): session is Session & { status: "active" } {
  return session.status === "active";
}

export function isCompletedSession(
  session: Session,
): session is Session & { status: "completed"; completed_at: number } {
  return session.status === "completed";
}

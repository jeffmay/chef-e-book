import type { Recipe, RecipeVersion, Session } from "@recipe-book/shared";
import { Link } from "react-router";
import type { ReadonlyDeep } from "type-fest";
import { humanizeSeconds } from "../duration/humanizeSeconds.ts";
import { StarRating } from "../star_rating/StarRating.tsx";
import "./SessionCard.css";

export type SessionCardProps = ReadonlyDeep<{
  session: Session & { completed_at: number };
  /** Absent when the recipe has been deleted. */
  recipe?: Recipe;
  /** Absent when the version that was cooked has been deleted. */
  version?: RecipeVersion;
  onRate: (stars: number | undefined) => void;
  onArchivedChange: (archived: boolean) => void;
  onSaveVersion: () => void;
  onSaveRecipe: () => void;
  onDelete: () => void;
}>;

/** One completed session in the history. */
export function SessionCard({
  session,
  recipe,
  version,
  onRate,
  onArchivedChange,
  onSaveVersion,
  onSaveRecipe,
  onDelete,
}: SessionCardProps) {
  const title = recipe?.title ?? "Deleted recipe";
  const completed = new Date(session.completed_at).toLocaleDateString();
  const seconds = Math.max(0, Math.round((session.completed_at - session.started_at) / 1000));
  const archived = session.archived_at !== undefined;
  // The completion page shows the version, and a save needs it or what that page kept of it.
  const viewable = recipe !== undefined && version !== undefined;
  const saveable = recipe !== undefined && (version !== undefined || session.review !== undefined);

  return (
    <article className="session-card" aria-label={`${title}, completed ${completed}`}>
      <div className="session-card-header">
        <h3 className="session-card-title">
          {viewable ? <Link to={`/sessions/${session.id}`}>{title}</Link> : title}
        </h3>
        {archived && <span className="session-card-tag">archived</span>}
      </div>
      <p className="session-card-facts">
        {completed} — {humanizeSeconds(seconds)}
        {version !== undefined && ` — ${version.description}`}
      </p>
      <StarRating
        label={`Rating for ${title}`}
        stars={Math.round((session.rating ?? 0) / 2)}
        onRate={onRate}
      />
      <div className="session-card-actions">
        {saveable && (
          <>
            <button type="button" onClick={onSaveVersion}>
              Save as new version
            </button>
            <button type="button" onClick={onSaveRecipe}>
              Save as new recipe
            </button>
          </>
        )}
        <button type="button" onClick={() => onArchivedChange(!archived)}>
          {archived ? "Unarchive" : "Archive"}
        </button>
        <button type="button" onClick={onDelete}>
          Delete
        </button>
      </div>
    </article>
  );
}

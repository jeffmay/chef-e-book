import type { Recipe, RecipeVersion, Session } from "@recipe-book/shared";
import { Link } from "react-router";
import type { ReadonlyDeep } from "type-fest";
import { sessionProgress } from "../../utils/sessionProgress.ts";
import { humanizeSeconds } from "../duration/humanizeSeconds.ts";
import "./ActiveSessionCard.css";

export type ActiveSessionCardProps = ReadonlyDeep<{
  session: Session;
  recipe: Recipe;
  version: RecipeVersion;
  /** The book's per-ingredient time, for versions without their own. */
  secondsPerIngredient: number;
  onDelete: () => void;
}>;

/** One session still being cooked: how far along it is, a link back into it, and Delete. */
export function ActiveSessionCard({
  session,
  recipe,
  version,
  secondsPerIngredient,
  onDelete,
}: ActiveSessionCardProps) {
  const started = new Date(session.started_at).toLocaleDateString();
  const { percent, remainingSeconds } = sessionProgress(session, version, secondsPerIngredient);

  return (
    <article className="active-session-card" aria-label={`${recipe.title}, started ${started}`}>
      <h3 className="active-session-card-title">
        <Link to={`/sessions/${session.id}`} target="_blank" rel="noopener">
          {recipe.title}
        </Link>
      </h3>
      <p className="active-session-card-facts">
        Started {started} — {version.description}
      </p>
      <div
        className="active-session-card-progress"
        role="progressbar"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={percent}
        aria-label={`Progress of ${recipe.title}`}
      >
        <div className="active-session-card-progress-fill" style={{ width: `${percent}%` }} />
      </div>
      <p>
        {percent}% complete — about {humanizeSeconds(remainingSeconds)} left
      </p>
      <button type="button" className="active-session-card-delete" onClick={onDelete}>
        Delete
      </button>
    </article>
  );
}

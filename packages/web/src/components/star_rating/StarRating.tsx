import { MAX_SESSION_STARS } from "@recipe-book/shared";
import type { ReadonlyDeep } from "type-fest";
import "./StarRating.css";

export type StarRatingProps = ReadonlyDeep<{
  /** Accessible name of the group, saying what is being rated. */
  label: string;
  /** 0 when not rated. */
  stars: number;
  /** `undefined` clears the rating (pressing the chosen star again). */
  onRate: (stars: number | undefined) => void;
}>;

const STARS = Array.from({ length: MAX_SESSION_STARS }, (_, i) => i + 1);

export function StarRating({ label, stars, onRate }: StarRatingProps) {
  return (
    <div className="star-rating" role="group" aria-label={label}>
      {STARS.map((star) => (
        <button
          key={star}
          type="button"
          className="star-rating-star"
          aria-label={`${star} ${star === 1 ? "star" : "stars"}`}
          aria-pressed={star === stars}
          onClick={() => onRate(star === stars ? undefined : star)}
        >
          {star <= stars ? "★" : "☆"}
        </button>
      ))}
    </div>
  );
}

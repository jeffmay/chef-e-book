import "./LicensedBadge.css";

/** What the badge says when hovered, and to a screen reader. */
export const LICENSED_BADGE_TITLE = "Server powered! (can use AI features)";

/**
 * A "⚡️" shown beside someone who has a Server AI license. Its title says what it means in words,
 * for a screen reader and for a pointer that hovers.
 */
export function LicensedBadge() {
  return (
    <span
      className="licensed-badge"
      role="img"
      title={LICENSED_BADGE_TITLE}
      aria-label={LICENSED_BADGE_TITLE}
    >
      ⚡️
    </span>
  );
}

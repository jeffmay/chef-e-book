import type { ReadonlyDeep } from "type-fest";
import "./LicensedBadge.css";

export type LicensedBadgeProps = ReadonlyDeep<{
  /** Who it is about, for the explanation it carries: "Ada has a Server AI license". */
  who?: string;
}>;

/**
 * A solid black "AI" tag, shown beside someone who has a Server AI license. Its title says so in
 * words, for a screen reader and for a pointer that hovers.
 */
export function LicensedBadge({ who }: LicensedBadgeProps) {
  const title = `${who ?? "You"} ${who === undefined ? "have" : "has"} a Server AI license`;
  return (
    <abbr className="licensed-badge" title={title} aria-label={title}>
      AI
    </abbr>
  );
}

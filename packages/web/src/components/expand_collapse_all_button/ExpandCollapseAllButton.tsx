import type { ReadonlyDeep } from "type-fest";
import "./ExpandCollapseAllButton.css";

/** What pressing the button does to the rows below it. */
export type ExpandCollapseAllAction = "collapse_all" | "expand_all";

export type ExpandCollapseAllButtonProps = ReadonlyDeep<{
  /** Whether pressing it collapses everything below, or expands it. Decides the icon. */
  action: ExpandCollapseAllAction;
  /** Accessible name, e.g. "Collapse all below folder Soups". */
  label: string;
  onClick: () => void;
}>;

/**
 * A square icon button that collapses or expands everything below a tree row. The two carets
 * point toward each other to collapse and away from each other to expand. They are stroked
 * lines, so the icon stays solid black on the e-ink screen rather than relying on a glyph font.
 *
 * It is a plain button with no state of its own: the owner works out which `action` applies
 * (see `expandCollapseAllAction`) and what happens on press.
 */
export function ExpandCollapseAllButton({ action, label, onClick }: ExpandCollapseAllButtonProps) {
  const collapsing = action === "collapse_all";
  return (
    <button
      type="button"
      className={`expand-collapse-all-button expand-collapse-all-button--${collapsing ? "collapse" : "expand"}`}
      onClick={onClick}
      aria-label={label}
    >
      <svg
        className="expand-collapse-all-button__icon"
        viewBox="0 0 24 24"
        aria-hidden="true"
        focusable="false"
      >
        {collapsing ? (
          <>
            <polyline points="6,5 12,10 18,5" />
            <polyline points="6,19 12,14 18,19" />
          </>
        ) : (
          <>
            <polyline points="6,10 12,5 18,10" />
            <polyline points="6,14 12,19 18,14" />
          </>
        )}
      </svg>
    </button>
  );
}

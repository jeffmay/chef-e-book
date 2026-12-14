import { useRef, type FocusEvent } from "react";
import type { ReadonlyDeep } from "type-fest";
import { LicensedBadge } from "./licensed_badge/LicensedBadge.tsx";
import "./UserMenu.css";

type UserMenuProps = ReadonlyDeep<{
  userName: string;
  /** Whether the user has a Server AI license on a linked server: shows the "AI" badge. */
  licensed?: boolean;
  onProfile: () => void;
  /** Leaves this user for the user picker. Omitted, the menu has no "Switch user" item. */
  onSwitchUser?: () => void;
}>;

export function UserMenu({ userName, licensed = false, onProfile, onSwitchUser }: UserMenuProps) {
  const detailsRef = useRef<HTMLDetailsElement>(null);

  function close() {
    if (detailsRef.current) detailsRef.current.open = false;
  }

  function handleBlur(e: FocusEvent<HTMLDetailsElement>) {
    const related = e.relatedTarget instanceof Node ? e.relatedTarget : null;
    if (!e.currentTarget.contains(related)) close();
  }

  function handleProfile() {
    close();
    onProfile();
  }

  return (
    <details ref={detailsRef} className="user-menu" onBlur={handleBlur}>
      <summary
        className="user-menu-trigger"
        aria-label={`User menu for ${userName}${licensed ? ", who has a Server AI license" : ""}`}
      >
        {userName} {licensed && <LicensedBadge who={userName} />} ▾
      </summary>
      <div className="user-menu-dropdown" role="menu">
        <button className="user-menu-item" role="menuitem" onClick={handleProfile}>
          Profile settings
        </button>
        {onSwitchUser !== undefined && (
          <button
            className="user-menu-item"
            role="menuitem"
            onClick={() => {
              close();
              onSwitchUser();
            }}
          >
            Switch user
          </button>
        )}
      </div>
    </details>
  );
}

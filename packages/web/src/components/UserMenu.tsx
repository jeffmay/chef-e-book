import { type FocusEvent, type KeyboardEvent, useEffect, useRef } from "react";
import type { ReadonlyDeep } from "type-fest";
import { LicensedBadge } from "./licensed_badge/LicensedBadge.tsx";
import { ServersMenu, type ServersMenuProps } from "./servers_menu/ServersMenu.tsx";
import "./UserMenu.css";

type UserMenuProps = ReadonlyDeep<{
  userName: string;
  /** Whether the user has a Server AI license on a linked server: shows the ⚡️ badge. */
  licensed?: boolean;
  onProfile: () => void;
  /** Leaves this user for the user picker. Omitted, the menu has no "Switch user" item. */
  onSwitchUser?: () => void;
  /** The "Servers" item and its list. Omitted, the menu has neither. */
  servers?: ServersMenuProps;
  /** Each time this goes up, the menu opens to show the servers (and what went wrong). */
  serversRequests?: number;
  /** The menu closed, however it did. */
  onClose?: () => void;
}>;

export function UserMenu({
  userName,
  licensed = false,
  onProfile,
  onSwitchUser,
  servers,
  serversRequests = 0,
  onClose,
}: UserMenuProps) {
  const detailsRef = useRef<HTMLDetailsElement>(null);
  const dropdownRef = useRef<HTMLDivElement>(null);
  /** What had the focus before the menu opened itself, to give it back on Escape. */
  const openerRef = useRef<HTMLElement | null>(null);
  const seenRequests = useRef(serversRequests);

  function close() {
    if (detailsRef.current) detailsRef.current.open = false;
  }

  // Opens over whatever is showing, a modal included, and takes the focus so Escape closes it
  useEffect(() => {
    if (serversRequests === seenRequests.current) return;
    seenRequests.current = serversRequests;
    const details = detailsRef.current;
    if (details === null) return;
    const active = document.activeElement;
    if (active instanceof HTMLElement && !details.contains(active)) openerRef.current = active;
    details.open = true;
    details.dataset["showingServers"] = "true";
    dropdownRef.current?.focus();
  }, [serversRequests]);

  function handleBlur(e: FocusEvent<HTMLDetailsElement>) {
    const related = e.relatedTarget instanceof Node ? e.relatedTarget : null;
    // Only when focus moved to something outside: a touch does not focus what it taps, and a
    // button that goes away when pressed drops the focus. Taps outside are caught below.
    if (related !== null && !e.currentTarget.contains(related)) close();
  }

  /** Close on click outside (catches non-focusable targets). */
  useEffect(() => {
    function handlePointerDown(e: PointerEvent) {
      const details = detailsRef.current;
      if (details?.open && e.target instanceof Node && !details.contains(e.target)) close();
    }
    document.addEventListener("pointerdown", handlePointerDown);
    return () => document.removeEventListener("pointerdown", handlePointerDown);
  }, []);

  function handleKeyDown(e: KeyboardEvent<HTMLDetailsElement>) {
    const details = e.currentTarget;
    if (e.key !== "Escape" || !details.open) return;
    e.preventDefault();
    e.stopPropagation();
    // Read before closing: closing runs `onToggle`, which forgets the opener
    const opener = openerRef.current;
    close();
    if (opener?.isConnected) opener.focus();
    else details.querySelector("summary")?.focus();
  }

  function handleProfile() {
    close();
    onProfile();
  }

  return (
    <details
      ref={detailsRef}
      className="user-menu"
      onBlur={handleBlur}
      onKeyDown={handleKeyDown}
      onToggle={(e) => {
        if (e.currentTarget.open) return;
        delete e.currentTarget.dataset["showingServers"];
        openerRef.current = null;
        onClose?.();
      }}
    >
      <summary
        className="user-menu-trigger"
        aria-label={`User menu for ${userName}${licensed ? ", who has a Server AI license" : ""}`}
      >
        {userName} {licensed && <LicensedBadge />} ▾
      </summary>
      <div ref={dropdownRef} className="user-menu-dropdown" role="menu" tabIndex={-1}>
        <button className="user-menu-item" role="menuitem" onClick={handleProfile}>
          Profile settings
        </button>
        {servers !== undefined && (
          <ServersMenu
            {...servers}
            onOpen={() => {
              close();
              servers.onOpen();
            }}
            onConnectNew={() => {
              close();
              servers.onConnectNew();
            }}
          />
        )}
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

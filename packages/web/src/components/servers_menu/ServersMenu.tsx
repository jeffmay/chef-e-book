import type { ServerUrl } from "@recipe-book/shared";
import { useState } from "react";
import type { ReadonlyDeep } from "type-fest";
import type { LinkedServer, ServerStatus } from "../../hooks/useLinkedServers.ts";
import "./ServersMenu.css";

export type ServersMenuProps = ReadonlyDeep<{
  servers: LinkedServer[];
  /** The server AI requests go to; every server is synced with. */
  aiServer: ServerUrl | undefined;
  /** "Servers": opens the Servers page. */
  onOpen: () => void;
  /** "Connect to Server": opens the Servers page at its form for linking one. */
  onConnectNew: () => void;
  onUseForAi: (server: ServerUrl) => void;
  /** Logs in to a server with no session, and otherwise tries it again. */
  onConnect: (server: ServerUrl) => Promise<void>;
}>;

/** Whether this device can reach a server with its session there. */
export function describeConnection(status: ReadonlyDeep<ServerStatus>): string {
  switch (status.state) {
    case "idle":
    case "syncing":
      return "Connecting…";
    case "synced":
    case "refused":
    case "invalid":
      return "Connected";
    case "logged_out":
    case "unavailable":
      return "Not connected";
  }
}

/** While a server syncs again, the menu goes by how the last sync left it. */
function shownStatus({ status, last_status }: ReadonlyDeep<LinkedServer>): ServerStatus {
  return status.state === "syncing" ? (last_status ?? status) : status;
}

/** What the button beside a server offers: nothing while all is well. */
function connectAction(
  status: ReadonlyDeep<ServerStatus>,
  error: string | undefined,
): "Connect" | "Retry" | null {
  switch (status.state) {
    case "logged_out":
      return error === undefined ? "Connect" : "Retry";
    case "unavailable":
    case "refused":
    case "invalid":
      return "Retry";
    case "idle":
    case "syncing":
    case "synced":
      return error === undefined ? null : "Retry";
  }
}

/**
 * The header menu's "Servers" item and, beneath or beside it, each linked server: whether it is
 * connected, whether AI requests go to it (⚡️), what last went wrong with it, and buttons to use it
 * for AI or connect to it.
 */
export function ServersMenu({
  servers,
  aiServer,
  onOpen,
  onConnectNew,
  onUseForAi,
  onConnect,
}: ServersMenuProps) {
  const [connecting, setConnecting] = useState<ServerUrl | null>(null);

  async function connect(server: ServerUrl) {
    setConnecting(server);
    // Called straight from the press: logging in asks for a passkey, which needs one
    await onConnect(server);
    setConnecting(null);
  }

  return (
    <div className="servers-menu">
      <button
        type="button"
        className="user-menu-item servers-menu-parent"
        role="menuitem"
        aria-haspopup="true"
        onClick={onOpen}
      >
        <span className="servers-menu-arrow" aria-hidden="true">
          ◂
        </span>
        Servers
      </button>
      <div className="servers-menu-list" role="group" aria-label="Your servers">
        <ul className="servers-menu-servers">
          {servers.map((entry) => {
            const { server, error, ai_error } = entry;
            const status = shownStatus(entry);
            const forAi = server === aiServer;
            const action = connectAction(status, error);
            return (
              <li key={server} className="servers-menu-server" aria-label={server}>
                <span className="servers-menu-address">
                  {forAi && (
                    <span role="img" aria-label="Receives AI requests" title="Receives AI requests">
                      ⚡️{" "}
                    </span>
                  )}
                  {server}
                </span>
                <span className="servers-menu-status">{describeConnection(status)}</span>
                {error !== undefined && (
                  <p className="field-error servers-menu-error" role="alert">
                    {error}
                  </p>
                )}
                {ai_error !== undefined && (
                  <p className="field-error servers-menu-error" role="alert">
                    Server AI: {ai_error}
                  </p>
                )}
                {(!forAi || action !== null) && (
                  <div className="servers-menu-actions">
                    {!forAi && (
                      <button
                        type="button"
                        aria-label={`Use ${server} for AI`}
                        onClick={() => onUseForAi(server)}
                      >
                        Use for AI
                      </button>
                    )}
                    {action !== null && (
                      <button
                        type="button"
                        aria-label={`${action} ${server}`}
                        disabled={connecting !== null}
                        onClick={() => void connect(server)}
                      >
                        {action}
                      </button>
                    )}
                  </div>
                )}
              </li>
            );
          })}
        </ul>
        <button type="button" className="user-menu-item servers-menu-add" onClick={onConnectNew}>
          🔌 Connect to Server
        </button>
      </div>
    </div>
  );
}

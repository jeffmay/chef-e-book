import type { ServerUrl, SyncFailure, UserServerApi } from "@recipe-book/shared";
import { useEffect, useRef, useState, type FormEvent } from "react";
import type { ReadonlyDeep } from "type-fest";
import type {
  DeviceRequestView,
  LinkedServer,
  ServerActionError,
  ServerStatus,
} from "../../hooks/useLinkedServers.ts";
import { Modal } from "../modal/Modal.tsx";
import { RemoveButton } from "../row_actions/RemoveButton.tsx";
import { ServerAiLicense } from "../server_ai_license/ServerAiLicense.tsx";
import "./LinkedServers.css";

export type LinkedServersProps = ReadonlyDeep<{
  servers: LinkedServer[];
  syncFailures: SyncFailure[];
  /** The account's username, offered when linking another server. */
  username: string | undefined;
  /**
   * False on a device that joined from a server and is waiting for approval. Undefined while the
   * account loads: then neither the waiting note nor the account's own actions (unlinking, linking
   * another server) show, since the account may not have this device on it.
   */
  deviceOnAccount: boolean | undefined;
  /** The address the link form starts with (the build's server, if any). */
  defaultAddress: string;
  onSyncNow: () => void;
  /** `forAi`: whether AI requests should go to the server once linked. */
  onLink: (address: string, username: string, forAi: boolean) => Promise<ServerActionError | null>;
  onLogIn: (server: ServerUrl) => Promise<ServerActionError | null>;
  onLogOut: (server: ServerUrl) => Promise<void>;
  onUnlink: (server: ServerUrl) => Promise<ServerActionError | null>;
  onApprove: (request: DeviceRequestView) => Promise<ServerActionError | null>;
  onDecline: (server: ServerUrl, request: DeviceRequestView) => Promise<ServerActionError | null>;
  onDismissFailure: (failureId: string) => void;
  /**
   * Each server's API, for its Server AI section (licenses, link codes). Without it the section is
   * left out.
   */
  apiFor?: (server: ServerUrl) => UserServerApi;
  /** Asks a server again for the user's server user. */
  onRefreshServerUser?: (server: ServerUrl) => Promise<void>;
  /** A new value moves the focus to the link form's address, once that form is there. */
  focusLinkRequest?: string | undefined;
}>;

/** What a server's status says to the user. */
export function describeServerStatus(status: ReadonlyDeep<ServerStatus>): string {
  switch (status.state) {
    case "idle":
      return "Not synced yet.";
    case "syncing":
      return "Syncing…";
    case "synced":
      return `Synced at ${new Date(status.at).toLocaleTimeString()}.`;
    case "logged_out":
      return "Logged out. Log in to sync your account here.";
    case "refused":
      return `Refused the last update: ${status.message}`;
    case "invalid":
      return `Sent a copy of your account this device does not trust, so none of it was used: ${status.message}`;
    case "unavailable":
      return status.message;
  }
}

/**
 * The servers the user's account is on: each one's sync status, logging in and out, unlinking,
 * new devices asking to join, the updates servers refused, and a form to link another server.
 */
export function LinkedServers({
  servers,
  syncFailures,
  username,
  deviceOnAccount,
  defaultAddress,
  onSyncNow,
  onLink,
  onLogIn,
  onLogOut,
  onUnlink,
  onApprove,
  onDecline,
  onDismissFailure,
  apiFor,
  onRefreshServerUser,
  focusLinkRequest,
}: LinkedServersProps) {
  const [address, setAddress] = useState(defaultAddress);
  const [name, setName] = useState(username ?? "");
  const [forAi, setForAi] = useState(true);
  const addressRef = useRef<HTMLInputElement>(null);
  const focused = useRef<string | undefined>(undefined);
  useEffect(() => {
    const input = addressRef.current;
    // The form is only there once this device may link servers
    if (focusLinkRequest === undefined || focused.current === focusLinkRequest) return;
    if (input === null) return;
    focused.current = focusLinkRequest;
    input.scrollIntoView?.({ block: "center" });
    input.focus({ preventScroll: true });
  }, [focusLinkRequest, deviceOnAccount]);
  const [linking, setLinking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [unlinking, setUnlinking] = useState<ServerUrl | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const mounted = useRef(true);
  // Set on every mount: StrictMode mounts, unmounts and mounts again
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  /** Runs an action, showing its error (if any) above the server list. */
  async function act(key: string, action: () => Promise<ServerActionError | null | void>) {
    setBusy(key);
    setError(null);
    const failure = await action();
    if (!mounted.current) return;
    setBusy(null);
    if (failure) setError(failure.message);
  }

  async function handleLink(e: FormEvent) {
    e.preventDefault();
    setLinking(true);
    setError(null);
    const failure = await onLink(address, name, forAi);
    if (!mounted.current) return;
    setLinking(false);
    if (failure !== null) setError(failure.message);
  }

  return (
    <section className="linked-servers" aria-labelledby="linked-servers-heading">
      <h2 id="linked-servers-heading" className="linked-servers__heading">
        Your servers
      </h2>
      {deviceOnAccount === false && (
        <p className="linked-servers__waiting" role="status">
          This device is waiting for approval. Open this app on another of your devices: it will ask
          whether to let this one in. Until then, this device cannot change your account.
        </p>
      )}
      {servers.length === 0 ? (
        <p className="linked-servers__note">
          Your account is only on this device. Link a server to use it on your other devices.
        </p>
      ) : (
        <ul className="linked-servers__list">
          {servers.map(({ server, status, device_requests, server_user, server_user_error }) => (
            <li key={server} className="linked-servers__server">
              <span className="linked-servers__address">{server}</span>
              <span className="linked-servers__status">{describeServerStatus(status)}</span>
              <div className="linked-servers__actions">
                {status.state === "logged_out" ? (
                  <button
                    type="button"
                    disabled={busy !== null}
                    onClick={() => void act(`login ${server}`, () => onLogIn(server))}
                  >
                    Log in
                  </button>
                ) : (
                  <button
                    type="button"
                    disabled={busy !== null}
                    onClick={() => void act(`logout ${server}`, () => onLogOut(server))}
                  >
                    Log out
                  </button>
                )}
              </div>
              {deviceOnAccount === true && (
                <RemoveButton label={`Unlink ${server}`} onClick={() => setUnlinking(server)} />
              )}
              {apiFor !== undefined &&
                onRefreshServerUser !== undefined &&
                status.state !== "logged_out" && (
                  <ServerAiLicense
                    server={server}
                    serverUser={server_user}
                    serverUserError={server_user_error}
                    api={apiFor(server)}
                    onChanged={() => onRefreshServerUser(server)}
                  />
                )}
              {device_requests.length > 0 && (
                <ul className="linked-servers__requests" aria-label={"Devices asking to join"}>
                  {device_requests.map((request) => (
                    <li key={request.device.device_id} className="linked-servers__request">
                      <span>
                        <strong>{request.device.name}</strong> asks to join your account (asked{" "}
                        {new Date(request.requested_at).toLocaleString()}).
                      </span>
                      <div className="linked-servers__actions">
                        <button
                          type="button"
                          disabled={busy !== null}
                          onClick={() =>
                            void act(`approve ${request.device.device_id}`, () =>
                              onApprove(request),
                            )
                          }
                        >
                          Approve {request.device.name}
                        </button>
                        <button
                          type="button"
                          disabled={busy !== null}
                          onClick={() =>
                            void act(`decline ${request.device.device_id}`, () =>
                              onDecline(server, request),
                            )
                          }
                        >
                          Decline
                        </button>
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </li>
          ))}
        </ul>
      )}
      {servers.length > 0 && (
        <div className="linked-servers__actions">
          <button type="button" onClick={onSyncNow}>
            Sync now
          </button>
        </div>
      )}
      {error !== null && (
        <p className="field-error" role="alert">
          {error}
        </p>
      )}

      {syncFailures.length > 0 && (
        <>
          <h3 className="linked-servers__subheading">Updates a server refused</h3>
          <ul className="linked-servers__list">
            {syncFailures.map((failure) => (
              <li key={failure.failure_id} className="linked-servers__failure">
                <span>
                  {failure.server} refused an update on{" "}
                  {new Date(failure.failed_at).toLocaleString()}: {failure.message}
                </span>
                <div className="linked-servers__actions">
                  <button type="button" onClick={() => onDismissFailure(failure.failure_id)}>
                    Dismiss
                  </button>
                </div>
              </li>
            ))}
          </ul>
        </>
      )}

      {deviceOnAccount === true && (
        <form className="linked-servers__form" onSubmit={(e) => void handleLink(e)}>
          <h3 className="linked-servers__subheading">Link a server</h3>
          <p className="linked-servers__note">
            Joining makes a passkey for the server, which you use to log in to it from any device. A
            server you joined before asks for that passkey instead.
          </p>
          <label className="linked-servers__label" htmlFor="linked-servers-address">
            Server address
          </label>
          <input
            ref={addressRef}
            id="linked-servers-address"
            className="linked-servers__input"
            type="url"
            value={address}
            onChange={(e) => setAddress(e.target.value)}
            autoComplete="url"
          />
          <label className="linked-servers__label" htmlFor="linked-servers-username">
            Username
          </label>
          <input
            id="linked-servers-username"
            className="linked-servers__input"
            type="text"
            value={name}
            onChange={(e) => setName(e.target.value)}
            autoComplete="username"
            autoCapitalize="none"
          />
          <label className="linked-servers__choice" htmlFor="linked-servers-use-ai">
            <input
              id="linked-servers-use-ai"
              type="checkbox"
              checked={forAi}
              onChange={(e) => setForAi(e.target.checked)}
            />
            Use this server for AI
          </label>
          {linking && <p role="status">Waiting for the passkey…</p>}
          <div className="linked-servers__actions">
            <button type="submit" disabled={linking || address.trim() === "" || name.trim() === ""}>
              Link with a passkey
            </button>
          </div>
        </form>
      )}

      {unlinking !== null && (
        <Modal
          title={`Unlink ${unlinking}?`}
          onClose={() => {
            setUnlinking(null);
            return true;
          }}
          onEnterClickId="cancel"
          buttons={{
            cancel: { text: "Cancel", dangerous: false, onClick: () => setUnlinking(null) },
            unlink: {
              text: "Unlink",
              dangerous: true,
              onClick: () => {
                const server = unlinking;
                setUnlinking(null);
                void act(`unlink ${server}`, () => onUnlink(server));
              },
            },
          }}
        >
          <p>
            Your account stops syncing with this server, on every device. Your passkey for it is
            kept, so you can link it again later.
          </p>
        </Modal>
      )}
    </section>
  );
}

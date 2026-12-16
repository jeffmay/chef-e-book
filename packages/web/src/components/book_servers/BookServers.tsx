import {
  BookRole,
  type AccessRequest,
  type AccessRequestId,
  type ServerUrl,
} from "@recipe-book/shared";
import { useEffect, useId, useRef, useState } from "react";
import type { ReadonlyDeep } from "type-fest";
import type { BookActionResult, BookServer } from "../../hooks/useBookServerSync.ts";
import { LicensedBadge } from "../licensed_badge/LicensedBadge.tsx";
import "./BookServers.css";

export type BookServersProps = ReadonlyDeep<{
  /** The user's linked servers, as the open book sees them. */
  servers: BookServer[];
  onSyncNow: () => void;
  onShare: (server: ServerUrl) => Promise<BookActionResult>;
  onRequestRole: (server: ServerUrl, role: BookRole) => Promise<BookActionResult>;
  onWithdraw: (server: ServerUrl, requestId: AccessRequestId) => Promise<BookActionResult>;
  onApprove: (
    server: ServerUrl,
    requestId: AccessRequestId,
    role: BookRole,
  ) => Promise<BookActionResult>;
  onDecline: (server: ServerUrl, requestId: AccessRequestId) => Promise<BookActionResult>;
  /** The book's owners on a server, or why they could not be read. */
  loadOwners: (server: ServerUrl) => Promise<{ name: string }[] | string>;
  /**
   * The book's members on a server (for a member), or why they could not be read. `licensed` says
   * who has Server AI there. Without it no members are listed.
   */
  loadMembers?: (server: ServerUrl) => Promise<BookMemberRow[] | string>;
}>;

/** A member of the book on a server, as the member list shows them. */
export type BookMemberRow = { user_id: string; name: string; role: BookRole; licensed?: boolean };

const ROLE_WORDS = {
  owner: "an owner",
  editor: "an editor",
  viewer: "a viewer",
} as const satisfies Record<BookRole, string>;

function describeRole(role: BookRole): string {
  switch (role) {
    case "owner":
      return "You are an owner here: you can edit the book and approve requests.";
    case "editor":
      return "You are an editor here.";
    case "viewer":
      return "You are a viewer here: changes made on this device are not sent.";
  }
}

function RoleSelect({
  id,
  label,
  value,
  onChange,
}: ReadonlyDeep<{
  id: string;
  label: string;
  value: BookRole;
  onChange: (role: BookRole) => void;
}>) {
  return (
    <span className="book-servers__role">
      <label htmlFor={id}>{label}</label>
      <select
        id={id}
        value={value}
        onChange={(e) => {
          const role = BookRole.type(e.target.value);
          if (typeof role === "string") onChange(role);
        }}
      >
        {BookRole.values.map((role) => (
          <option key={role} value={role}>
            {role}
          </option>
        ))}
      </select>
    </span>
  );
}

/** A request an owner can approve, with the role to grant. */
function RequestRow({
  idPrefix,
  request,
  busy,
  onApprove,
  onDecline,
}: ReadonlyDeep<{
  idPrefix: string;
  request: AccessRequest;
  busy: boolean;
  onApprove: (role: BookRole) => void;
  onDecline: () => void;
}>) {
  const [role, setRole] = useState<BookRole>(request.role);
  return (
    <li className="book-servers__request">
      <span>
        <strong>{request.user_name}</strong> asks to be {ROLE_WORDS[request.role]}.
      </span>
      <div className="book-servers__actions">
        <RoleSelect
          id={`${idPrefix}-${request.id}`}
          label={`Role for ${request.user_name}`}
          value={role}
          onChange={setRole}
        />
        <button type="button" disabled={busy} onClick={() => onApprove(role)}>
          Approve {request.user_name}
        </button>
        <button type="button" disabled={busy} onClick={onDecline}>
          Decline {request.user_name}
        </button>
      </div>
    </li>
  );
}

/** Who to ask for a role, read from the server when the user has none. */
function Owners({
  server,
  loadOwners,
}: ReadonlyDeep<{
  server: ServerUrl;
  loadOwners: (server: ServerUrl) => Promise<{ name: string }[] | string>;
}>) {
  const [owners, setOwners] = useState<string | null>(null);
  useEffect(() => {
    let cancelled = false;
    void loadOwners(server).then((result) => {
      if (cancelled) return;
      setOwners(
        typeof result === "string"
          ? result
          : `Its owners: ${result.map((o) => o.name).join(", ")}.`,
      );
    });
    return () => {
      cancelled = true;
    };
  }, [server, loadOwners]);
  return owners === null ? null : <p className="book-servers__note">{owners}</p>;
}

/** The book's members on a server, read when shown and again when their number changes. */
function Members({
  server,
  count,
  loadMembers,
}: ReadonlyDeep<{
  server: ServerUrl;
  count: number;
  loadMembers: (server: ServerUrl) => Promise<BookMemberRow[] | string>;
}>) {
  const [members, setMembers] = useState<readonly BookMemberRow[] | string | null>(null);
  useEffect(() => {
    let cancelled = false;
    void loadMembers(server).then((result) => {
      if (!cancelled) setMembers(result);
    });
    return () => {
      cancelled = true;
    };
  }, [server, count, loadMembers]);
  if (members === null) return null;
  if (typeof members === "string") return <p className="book-servers__note">{members}</p>;
  return (
    <ul className="book-servers__members" aria-label={`Members on ${server}`}>
      {members.map((member) => (
        <li key={member.user_id} className="book-servers__member">
          {member.name}
          {member.licensed === true && (
            <>
              {" "}
              <LicensedBadge who={member.name} />
            </>
          )}{" "}
          <span className="book-servers__member-role">({member.role})</span>
        </li>
      ))}
    </ul>
  );
}

/**
 * Where the open book is shared: for each of the user's servers, whether the book is there and the
 * user's role, with ways to put it there, ask for a role, and (for owners) approve requests.
 */
export function BookServers({
  servers,
  onSyncNow,
  onShare,
  onRequestRole,
  onWithdraw,
  onApprove,
  onDecline,
  loadOwners,
  loadMembers,
}: BookServersProps) {
  const uid = useId();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [asking, setAsking] = useState<Readonly<Record<string, BookRole>>>({});
  const mounted = useRef(true);
  // Set on every mount: StrictMode mounts, unmounts and mounts again
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  async function act(action: () => Promise<BookActionResult>) {
    setBusy(true);
    setError(null);
    const failure = await action();
    if (!mounted.current) return;
    setBusy(false);
    setError(failure);
  }

  return (
    <section className="book-servers" aria-labelledby={`${uid}-heading`}>
      <h2 id={`${uid}-heading`} className="book-servers__heading">
        Sharing
      </h2>
      {servers.length === 0 ? (
        <p className="book-servers__note">
          This book is only on this device. Link a server on your profile to share it.
        </p>
      ) : (
        <ul className="book-servers__list">
          {servers.map((entry, index) => {
            const { server, status, role } = entry;
            const requests = Object.values(entry.access?.requests ?? {});
            const memberCount = Object.keys(entry.access?.members ?? {}).length;
            const noRole = status.state === "no_role";
            const askRole = asking[server] ?? "editor";
            return (
              <li key={server} className="book-servers__server">
                <span className="book-servers__address">{server}</span>
                {!entry.on_server && status.state !== "synced" ? (
                  <>
                    <p className="book-servers__note">This book is not on this server.</p>
                    <div className="book-servers__actions">
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void act(() => onShare(server))}
                      >
                        Put this book on {server}
                      </button>
                    </div>
                  </>
                ) : status.state === "logged_out" ? (
                  <p className="book-servers__note">
                    Log in to this server on your profile to sync this book.
                  </p>
                ) : status.state === "unavailable" || status.state === "refused" ? (
                  <p className="book-servers__note">{status.message}</p>
                ) : noRole ? (
                  <>
                    <p className="book-servers__note">You have no role on this book here.</p>
                    <Owners server={server} loadOwners={loadOwners} />
                    {entry.my_request !== undefined ? (
                      <div className="book-servers__actions">
                        <span>
                          You asked to be {ROLE_WORDS[entry.my_request.role]}. An owner will see it.
                        </span>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => {
                            const id = entry.my_request?.id;
                            if (id !== undefined) void act(() => onWithdraw(server, id));
                          }}
                        >
                          Withdraw
                        </button>
                      </div>
                    ) : (
                      <div className="book-servers__actions">
                        <RoleSelect
                          id={`${uid}-ask-${index}`}
                          label="Role to ask for"
                          value={askRole}
                          onChange={(r) => setAsking((prev) => ({ ...prev, [server]: r }))}
                        />
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void act(() => onRequestRole(server, askRole))}
                        >
                          Ask for a role
                        </button>
                      </div>
                    )}
                  </>
                ) : (
                  <>
                    {role !== undefined && (
                      <p className="book-servers__note">{describeRole(role)}</p>
                    )}
                    <p className="book-servers__note">
                      {status.state === "synced"
                        ? `Synced at ${new Date(status.at).toLocaleTimeString()}.`
                        : status.state === "syncing"
                          ? "Syncing…"
                          : "Not synced yet."}
                      {memberCount > 0 &&
                        ` ${memberCount} ${memberCount === 1 ? "member" : "members"}.`}
                    </p>
                    {loadMembers !== undefined && role !== undefined && (
                      <Members server={server} count={memberCount} loadMembers={loadMembers} />
                    )}
                    {role === "owner" && requests.length > 0 && (
                      <ul className="book-servers__requests" aria-label="Requests for a role">
                        {requests.map((request) => (
                          <RequestRow
                            key={request.id}
                            idPrefix={`${uid}-grant-${index}`}
                            request={request}
                            busy={busy}
                            onApprove={(granted) =>
                              void act(() => onApprove(server, request.id, granted))
                            }
                            onDecline={() => void act(() => onDecline(server, request.id))}
                          />
                        ))}
                      </ul>
                    )}
                  </>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {error !== null && (
        <p className="field-error" role="alert">
          {error}
        </p>
      )}
      {servers.some((s) => s.on_server) && (
        <div className="book-servers__actions">
          <button type="button" onClick={onSyncNow}>
            Sync now
          </button>
        </div>
      )}
    </section>
  );
}

import { shortPasswordProblem, type UserId } from "@recipe-book/shared";
import { useEffect, useRef, useState, type FormEvent } from "react";
import type { ReadonlyDeep } from "type-fest";
import { AcceptOrCancelEditor } from "../components/accept_or_cancel_editor/AcceptOrCancelEditor.tsx";
import { EditActions } from "../components/edit_actions/EditActions.tsx";
import type { UnlockResult } from "../storage/userDatabases.ts";
import type { UserRegistryEntry } from "../storage/userRegistry.ts";
import { LicensedBadge } from "../components/licensed_badge/LicensedBadge.tsx";
import "./SelectUserPage.css";

export type NewDeviceUser = {
  name: string;
  shortPassword?: string;
};

type SelectUserPageProps = ReadonlyDeep<{
  /** The users on this device, in the order to show them. */
  users: UserRegistryEntry[];
  /** Switches to a user; `password` is given once the user has been asked for one. */
  onUnlock: (
    id: UserId,
    password: string | undefined,
    signal: AbortSignal,
  ) => Promise<UnlockResult>;
  /** Creates a user on this device and switches to them. */
  onCreate: (user: NewDeviceUser, signal: AbortSignal) => Promise<void>;
  /**
   * Logs in to a server with a passkey and brings that account to this device; returns why it
   * could not, or `null`. Without it, the page offers only users made here.
   */
  onJoin?: (address: string, username: string) => Promise<string | null>;
  /** The address the log-in form starts with (the build's server, if any). */
  defaultServerAddress?: string;
}>;

function describeFailure(result: UnlockResult): string | null {
  switch (result.status) {
    case "wrong_password":
      return "That short password is not right.";
    case "no_account":
      return "This book user's account could not be read on this device.";
    default:
      return null;
  }
}

function messageOf(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

/**
 * Who is using this device. Choosing a user switches to them, asking for their short password when
 * they have one; anyone can add a user here, with no server. Everyone on a device can see its books
 * (a device is a trust boundary), so the short password only keeps one user from acting as another.
 */
export function SelectUserPage({
  users,
  onUnlock,
  onCreate,
  onJoin,
  defaultServerAddress = "",
}: SelectUserPageProps) {
  const [askingId, setAskingId] = useState<UserId | null>(null);
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState<"checking" | "creating" | "joining" | null>(null);
  const [serverAddress, setServerAddress] = useState(defaultServerAddress);
  const [username, setUsername] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [repeatPassword, setRepeatPassword] = useState("");
  const [submitted, setSubmitted] = useState(false);

  // Checking and hashing a short password take seconds on a slow tablet: stop if the page goes.
  const controller = useRef<AbortController | null>(null);
  const passwordField = useRef<HTMLInputElement>(null);
  useEffect(() => () => controller.current?.abort(), []);
  function newSignal(): AbortSignal {
    controller.current?.abort();
    controller.current = new AbortController();
    return controller.current.signal;
  }

  async function unlock(user: ReadonlyDeep<UserRegistryEntry>, given: string | undefined) {
    setError(null);
    setBusy("checking");
    try {
      const result = await onUnlock(user.id, given, newSignal());
      if (result.status === "password_required") {
        setAskingId(user.id);
        setPassword("");
      } else if (result.status === "wrong_password") {
        setPassword("");
        // Back in the field (✔︎ took focus, if it was used), so trying again is just typing.
        passwordField.current?.focus();
      }
      setError(describeFailure(result));
    } catch (e) {
      setError(`Could not switch to ${user.name}: ${messageOf(e)}`);
    } finally {
      setBusy(null);
    }
  }

  function choose(user: ReadonlyDeep<UserRegistryEntry>) {
    if (user.has_short_password) {
      setError(null);
      setAskingId(user.id);
      setPassword("");
    } else {
      void unlock(user, undefined);
    }
  }

  const trimmedName = name.trim();
  const passwordProblem = newPassword === "" ? undefined : shortPasswordProblem(newPassword);
  const repeatProblem =
    newPassword !== "" && repeatPassword !== newPassword
      ? "The two short passwords are not the same."
      : undefined;
  const canCreate =
    trimmedName !== "" && passwordProblem === undefined && repeatProblem === undefined;

  async function handleCreate(e: FormEvent) {
    e.preventDefault();
    setSubmitted(true);
    if (!canCreate || busy !== null) return;
    setError(null);
    setBusy("creating");
    try {
      await onCreate(
        { name: trimmedName, ...(newPassword !== "" && { shortPassword: newPassword }) },
        newSignal(),
      );
    } catch (e) {
      setError(`Could not create the book user: ${messageOf(e)}`);
    } finally {
      setBusy(null);
    }
  }

  async function handleJoin(e: FormEvent) {
    e.preventDefault();
    if (onJoin === undefined || busy !== null || serverAddress.trim() === "") return;
    setError(null);
    setBusy("joining");
    const failure = await onJoin(serverAddress, username).catch(messageOf);
    // On success this page goes away (the joined user is active), so only a failure is shown.
    if (failure !== null) {
      setError(`Could not log in: ${failure}`);
      setBusy(null);
    }
  }

  return (
    <main className="select-user-page">
      <h1 className="page-title">Who is cooking?</h1>

      {error !== null && (
        <p className="field-error" role="alert">
          {error}
        </p>
      )}
      {busy !== null && (
        <p className="select-user-page__status" role="status">
          {busy === "checking"
            ? "Checking…"
            : busy === "joining"
              ? "Waiting for the passkey…"
              : "Creating the book user…"}
        </p>
      )}

      {users.length > 0 && (
        <section className="select-user-page__section" aria-labelledby="select-user-list-heading">
          <h2 id="select-user-list-heading" className="select-user-page__heading">
            Users on this device
          </h2>
          <ul className="select-user-page__list">
            {users.map((user) => (
              <li key={user.id} className="select-user-page__row">
                {askingId === user.id ? (
                  <AcceptOrCancelEditor
                    autoFocus
                    cancelLabel={`Cancel switching to ${user.name}`}
                    acceptLabel={`Switch to ${user.name}`}
                    onCancel={() => {
                      setAskingId(null);
                      setError(null);
                    }}
                    onAccept={() => {
                      if (password !== "" && busy === null) void unlock(user, password);
                    }}
                  >
                    <label
                      className="select-user-page__label"
                      htmlFor={`select-user-password-${user.id}`}
                    >
                      Short password for {user.name}
                    </label>
                    <input
                      ref={passwordField}
                      id={`select-user-password-${user.id}`}
                      className="select-user-page__input"
                      type="password"
                      autoComplete="current-password"
                      value={password}
                      // Read-only, not disabled: a disabled field loses focus, and with it the
                      // Enter and Escape that let the user try again or give up.
                      readOnly={busy !== null}
                      onChange={(e) => setPassword(e.target.value)}
                    />
                    <EditActions />
                  </AcceptOrCancelEditor>
                ) : (
                  <button
                    type="button"
                    className="select-user-page__choose"
                    aria-label={`Continue as ${user.name}${user.licensed === true ? ", who has a Server AI license" : ""}`}
                    disabled={busy !== null}
                    onClick={() => choose(user)}
                  >
                    {user.name}
                    {user.licensed === true && (
                      <>
                        {" "}
                        <LicensedBadge who={user.name} />
                      </>
                    )}
                    {user.has_short_password && (
                      <span className="select-user-page__lock" aria-hidden="true">
                        {" "}
                        🔒︎
                      </span>
                    )}
                  </button>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}

      <section className="select-user-page__section" aria-labelledby="select-user-create-heading">
        <h2 id="select-user-create-heading" className="select-user-page__heading">
          {users.length > 0 ? "Or add a book user" : "Add yourself to get started"}
        </h2>
        <p className="select-user-page__note">
          A book user lives on this device, with its own account. Nothing is sent anywhere until you
          link a server.
        </p>
        <form className="select-user-page__form" onSubmit={handleCreate} noValidate>
          <label className="select-user-page__label" htmlFor="select-user-name">
            Your name <span className="field-required">*</span>
          </label>
          <input
            id="select-user-name"
            className={`select-user-page__input${submitted && trimmedName === "" ? " field-input--error" : ""}`}
            type="text"
            autoComplete="name"
            autoFocus={users.length === 0}
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
          {submitted && trimmedName === "" && <p className="field-error">Enter your name.</p>}

          <label className="select-user-page__label" htmlFor="select-user-new-password">
            Short password (optional)
          </label>
          <p className="select-user-page__note" id="select-user-new-password-note">
            Asked for when someone switches to you on this device. It cannot be recovered, and it is
            not a server password.
          </p>
          <input
            id="select-user-new-password"
            className={`select-user-page__input${passwordProblem !== undefined ? " field-input--error" : ""}`}
            type="password"
            autoComplete="new-password"
            aria-describedby="select-user-new-password-note"
            value={newPassword}
            onChange={(e) => setNewPassword(e.target.value)}
          />
          {passwordProblem !== undefined && <p className="field-error">{passwordProblem}</p>}

          {newPassword !== "" && (
            <>
              <label className="select-user-page__label" htmlFor="select-user-repeat-password">
                Repeat the short password
              </label>
              <input
                id="select-user-repeat-password"
                className={`select-user-page__input${submitted && repeatProblem !== undefined ? " field-input--error" : ""}`}
                type="password"
                autoComplete="new-password"
                value={repeatPassword}
                onChange={(e) => setRepeatPassword(e.target.value)}
              />
              {submitted && repeatProblem !== undefined && (
                <p className="field-error">{repeatProblem}</p>
              )}
            </>
          )}

          <button type="submit" className="select-user-page__submit" disabled={busy !== null}>
            Add book user
          </button>
        </form>
      </section>

      {onJoin !== undefined && (
        <section className="select-user-page__section" aria-labelledby="select-user-join-heading">
          <h2 id="select-user-join-heading" className="select-user-page__heading">
            Log in from a server
          </h2>
          <p className="select-user-page__note">
            Already cooking on another device? Log in with your passkey to bring your account here.
            One of your other devices then approves this one.
          </p>
          <form className="select-user-page__form" onSubmit={(e) => void handleJoin(e)}>
            <label className="select-user-page__label" htmlFor="select-user-server">
              Server address
            </label>
            <input
              id="select-user-server"
              className="select-user-page__input"
              type="url"
              value={serverAddress}
              onChange={(e) => setServerAddress(e.target.value)}
              autoComplete="url"
            />
            <label className="select-user-page__label" htmlFor="select-user-username">
              Username (optional)
            </label>
            <input
              id="select-user-username"
              className="select-user-page__input"
              type="text"
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              autoComplete="username webauthn"
              autoCapitalize="none"
            />
            <button
              type="submit"
              className="select-user-page__submit"
              disabled={busy !== null || serverAddress.trim() === ""}
            >
              Log in with a passkey
            </button>
          </form>
        </section>
      )}
    </main>
  );
}

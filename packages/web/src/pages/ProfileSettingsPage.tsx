import { shortPasswordProblem } from "@recipe-book/shared";
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import type { ReadonlyDeep } from "type-fest";
import "./ProfileSettingsPage.css";

type ProfileSettingsPageProps = ReadonlyDeep<{
  /**
   * True until the account has loaded: the name and short password forms wait for it, since what
   * they show (and the short password they check) comes from the account.
   */
  loading?: boolean;
  currentName: string;
  /** Whether the account has a short password, so changing it asks for the current one. */
  hasShortPassword: boolean;
  /** Renames the user (a change this device signs). */
  onRename: (name: string) => Promise<void>;
  /** Sets or changes the short password; rejects with a message when `current` is not right. */
  onSetShortPassword: (
    current: string | undefined,
    next: string,
    signal: AbortSignal,
  ) => Promise<void>;
  /** Leaves the page. */
  onDone: () => void;
}> & {
  /** The servers section, drawn between the short password and "Done". */
  servers?: ReactNode;
};

function messageOf(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

/** The active user's name and short password on this device. */
export function ProfileSettingsPage({
  loading = false,
  currentName,
  hasShortPassword,
  onRename,
  onSetShortPassword,
  onDone,
  servers,
}: ProfileSettingsPageProps) {
  const [name, setName] = useState(currentName);
  const [nameStatus, setNameStatus] = useState<string | null>(null);
  const [nameError, setNameError] = useState<string | null>(null);
  const trimmed = name.trim();
  const isUnchanged = trimmed === currentName;

  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [repeat, setRepeat] = useState("");
  const [passwordSubmitted, setPasswordSubmitted] = useState(false);
  const [passwordBusy, setPasswordBusy] = useState(false);
  const [passwordStatus, setPasswordStatus] = useState<string | null>(null);
  const [passwordError, setPasswordError] = useState<string | null>(null);

  // Hashing takes seconds on a slow tablet: stop if the page goes.
  const controller = useRef<AbortController | null>(null);
  useEffect(() => () => controller.current?.abort(), []);

  async function handleRename(e: FormEvent) {
    e.preventDefault();
    if (trimmed === "" || isUnchanged) return;
    setNameStatus(null);
    setNameError(null);
    try {
      await onRename(trimmed);
      setNameStatus("Name saved.");
    } catch (error) {
      setNameError(`Could not rename: ${messageOf(error)}`);
    }
  }

  const nextProblem = next === "" ? "Enter a short password." : shortPasswordProblem(next);
  const repeatProblem = repeat !== next ? "The two short passwords are not the same." : undefined;
  const currentProblem =
    hasShortPassword && current === "" ? "Enter your current short password." : undefined;

  async function handleShortPassword(e: FormEvent) {
    e.preventDefault();
    setPasswordSubmitted(true);
    if (nextProblem !== undefined || repeatProblem !== undefined || currentProblem !== undefined) {
      return;
    }
    setPasswordStatus(null);
    setPasswordError(null);
    setPasswordBusy(true);
    controller.current?.abort();
    controller.current = new AbortController();
    try {
      await onSetShortPassword(
        hasShortPassword ? current : undefined,
        next,
        controller.current.signal,
      );
      setCurrent("");
      setNext("");
      setRepeat("");
      setPasswordSubmitted(false);
      setPasswordStatus("Short password saved.");
    } catch (error) {
      setPasswordError(messageOf(error));
    } finally {
      setPasswordBusy(false);
    }
  }

  const errorClass = (problem: string | undefined) =>
    passwordSubmitted && problem !== undefined ? " field-input--error" : "";

  return (
    <main className="profile-settings-page">
      <h1 className="page-title">Profile Settings</h1>

      {loading ? (
        <p className="profile-settings-page__note" role="status">
          Loading your account…
        </p>
      ) : (
        <>
          <form className="profile-settings-page__form" onSubmit={handleRename}>
            <label className="profile-settings-page__label" htmlFor="profile-name-input">
              Your name
            </label>
            <input
              id="profile-name-input"
              className="profile-settings-page__input"
              type="text"
              value={name}
              onChange={(e) => {
                setName(e.target.value);
                setNameStatus(null);
              }}
              autoComplete="name"
            />
            {nameError !== null && (
              <p className="field-error" role="alert">
                {nameError}
              </p>
            )}
            {nameStatus !== null && <p role="status">{nameStatus}</p>}
            <div className="profile-settings-page__actions">
              <button type="submit" disabled={trimmed === "" || isUnchanged}>
                Save name
              </button>
            </div>
          </form>

          <form className="profile-settings-page__form" onSubmit={handleShortPassword} noValidate>
            <h2 className="profile-settings-page__heading">Short password</h2>
            <p className="profile-settings-page__note">
              {hasShortPassword
                ? "Asked for when someone switches to you on this device."
                : "You have none, so anyone on this device can switch to you. Set one to ask for it."}
            </p>
            {hasShortPassword && (
              <>
                <label className="profile-settings-page__label" htmlFor="profile-current-password">
                  Current short password
                </label>
                <input
                  id="profile-current-password"
                  className={`profile-settings-page__input${errorClass(currentProblem)}`}
                  type="password"
                  autoComplete="current-password"
                  value={current}
                  onChange={(e) => setCurrent(e.target.value)}
                />
                {passwordSubmitted && currentProblem !== undefined && (
                  <p className="field-error">{currentProblem}</p>
                )}
              </>
            )}
            <label className="profile-settings-page__label" htmlFor="profile-new-password">
              New short password
            </label>
            <input
              id="profile-new-password"
              className={`profile-settings-page__input${errorClass(nextProblem)}`}
              type="password"
              autoComplete="new-password"
              value={next}
              onChange={(e) => setNext(e.target.value)}
            />
            {passwordSubmitted && nextProblem !== undefined && (
              <p className="field-error">{nextProblem}</p>
            )}
            <label className="profile-settings-page__label" htmlFor="profile-repeat-password">
              Repeat the new short password
            </label>
            <input
              id="profile-repeat-password"
              className={`profile-settings-page__input${errorClass(repeatProblem)}`}
              type="password"
              autoComplete="new-password"
              value={repeat}
              onChange={(e) => setRepeat(e.target.value)}
            />
            {passwordSubmitted && repeatProblem !== undefined && (
              <p className="field-error">{repeatProblem}</p>
            )}
            {passwordError !== null && (
              <p className="field-error" role="alert">
                {passwordError}
              </p>
            )}
            {passwordBusy && <p role="status">Saving…</p>}
            {passwordStatus !== null && <p role="status">{passwordStatus}</p>}
            <div className="profile-settings-page__actions">
              <button type="submit" disabled={passwordBusy}>
                {hasShortPassword ? "Change short password" : "Set short password"}
              </button>
            </div>
          </form>
        </>
      )}

      {servers}

      <div className="profile-settings-page__actions">
        <button type="button" onClick={onDone}>
          Done
        </button>
      </div>
    </main>
  );
}

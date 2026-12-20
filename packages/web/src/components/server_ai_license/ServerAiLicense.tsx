import {
  ContactKind,
  type ApiResult,
  type ContactSummary,
  type LicenseKindSummary,
  type LicenseRequestSummary,
  type LicenseSummary,
  type ServerUrl,
  type ServerUserSummary,
  type UserServerApi,
} from "@recipe-book/shared";
import { useCallback, useEffect, useId, useRef, useState, type FormEvent } from "react";
import type { ReadonlyDeep } from "type-fest";
import { LicensedBadge } from "../licensed_badge/LicensedBadge.tsx";
import "./ServerAiLicense.css";

/** What the section asks a server for. */
export type ServerLicenseApi = Pick<
  UserServerApi,
  | "licenseKinds"
  | "contacts"
  | "addContact"
  | "verifyContact"
  | "requestLicense"
  | "licenseRequests"
  | "withdrawLicenseRequest"
  | "makeLinkCode"
  | "link"
>;

export type ServerAiLicenseProps = ReadonlyDeep<{
  server: ServerUrl;
  /** The user's server user there (`null`: none yet), or `undefined` until the server has said. */
  serverUser: ServerUserSummary | null | undefined;
  /** Why the server user could not be read, when the last check failed (`serverUser` is then absent). */
  serverUserError?: string | undefined;
  /** The server's API, acting for the user. */
  api: ServerLicenseApi;
  /** Asks the server again for the server user, after something here may have changed it. */
  onChanged: () => Promise<void>;
}>;

const KIND_WORDS = { email: "Email address", phone: "Phone number" } as const satisfies Record<
  ContactKind,
  string
>;

/** One running license, in words. */
export function describeLicense(license: ReadonlyDeep<LicenseSummary>): string {
  const until =
    license.ends_at === null ? "" : `, until ${new Date(license.ends_at).toLocaleDateString()}`;
  return `${license.kind_name}, for the group ${license.group_name}${until}`;
}

/** What a license kind allows, in words. */
export function describeLicenseKind(kind: ReadonlyDeep<LicenseKindSummary>): string {
  const limits = [
    kind.max_jobs_per_month === null ? null : `${kind.max_jobs_per_month} jobs a month`,
    kind.max_tokens_per_month === null ? null : `${kind.max_tokens_per_month} tokens a month`,
    kind.max_concurrent_jobs === null ? null : `${kind.max_concurrent_jobs} at once`,
  ].filter((limit) => limit !== null);
  return limits.length === 0 ? kind.name : `${kind.name} (${limits.join(", ")})`;
}

/** Runs a request and hands back its value, or shows why it failed and hands back `undefined`. */
type Run = <T>(request: () => Promise<ApiResult<T>>) => Promise<T | undefined>;

/**
 * Server AI on one linked server: the user's licenses there, or a way to ask for one (with an email
 * address or phone number checked by a code), and linking this book user with another of theirs
 * so they share one server user and its licenses.
 */
export function ServerAiLicense({
  server,
  serverUser,
  serverUserError,
  api,
  onChanged,
}: ServerAiLicenseProps) {
  const uid = useId();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const mounted = useRef(true);
  // Set on every mount: StrictMode mounts, unmounts and mounts again
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const run: Run = useCallback(async (request) => {
    setBusy(true);
    setError(null);
    const reply = await request();
    if (!mounted.current) return undefined;
    setBusy(false);
    if (!reply.ok) {
      setError(reply.error);
      return undefined;
    }
    return reply.value;
  }, []);

  return (
    <section className="server-ai-license" aria-labelledby={`${uid}-heading`}>
      <h4 id={`${uid}-heading`} className="server-ai-license__heading">
        Server AI on {server}
      </h4>
      {serverUser === undefined && serverUserError !== undefined ? (
        <div className="server-ai-license__part">
          <p className="field-error" role="alert">
            Your license could not be checked: {serverUserError}
          </p>
          <div className="server-ai-license__actions">
            <button
              type="button"
              disabled={busy}
              onClick={() =>
                void (async () => {
                  setBusy(true);
                  await onChanged();
                  if (mounted.current) setBusy(false);
                })()
              }
            >
              Check again
            </button>
          </div>
        </div>
      ) : serverUser === undefined ? (
        <p className="server-ai-license__note">Checking your license…</p>
      ) : serverUser?.licensed === true ? (
        <>
          <p className="server-ai-license__licensed">
            <LicensedBadge /> You can use Server AI here.
          </p>
          <ul className="server-ai-license__list" aria-label="Your licenses">
            {serverUser.licenses.map((license) => (
              <li key={license.id}>{describeLicense(license)}</li>
            ))}
          </ul>
        </>
      ) : (
        <RequestLicense uid={uid} api={api} busy={busy} run={run} onChanged={onChanged} />
      )}
      {serverUser === null ? (
        <LinkWithCode uid={uid} api={api} busy={busy} run={run} onChanged={onChanged} />
      ) : serverUser !== undefined ? (
        <MakeLinkCode api={api} busy={busy} run={run} username={serverUser.username} />
      ) : null}
      {error !== null && (
        <p className="field-error" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}

type PartProps = ReadonlyDeep<{
  uid: string;
  api: ServerLicenseApi;
  busy: boolean;
  run: Run;
  onChanged: () => Promise<void>;
}>;

/** What the user has asked for, the kinds on offer and their contacts, read together. */
type LicenseState = {
  requests: LicenseRequestSummary[];
  kinds: LicenseKindSummary[];
  contacts: ContactSummary[];
};

/** Asking for a license: a kind, a checked email address or phone number, and the request. */
function RequestLicense({ uid, api, busy, run, onChanged }: PartProps) {
  const [state, setState] = useState<LicenseState | null>(null);
  const [kindId, setKindId] = useState("");
  const [contactId, setContactId] = useState("");
  const [contactKind, setContactKind] = useState<ContactKind>("email");
  const [contactValue, setContactValue] = useState("");
  const [code, setCode] = useState("");

  const load = useCallback(async () => {
    const requests = await run(() => api.licenseRequests());
    const kinds = requests && (await run(() => api.licenseKinds()));
    const contacts = kinds && (await run(() => api.contacts()));
    if (requests && kinds && contacts) {
      setState({ requests: requests.requests, kinds: kinds.kinds, contacts: contacts.contacts });
    }
  }, [api, run]);

  useEffect(() => {
    void load();
  }, [load]);

  if (state === null) {
    return (
      <p className="server-ai-license__note">You have no license here. Reading what to ask for…</p>
    );
  }

  const pending = state.requests.find((request) => request.status === "pending");
  if (pending !== undefined) {
    return (
      <div className="server-ai-license__part">
        <p>
          You asked for {pending.kind_name} on {new Date(pending.created_at).toLocaleDateString()}.
          An admin of this server will see it.
        </p>
        <div className="server-ai-license__actions">
          <button
            type="button"
            disabled={busy}
            onClick={() =>
              void (async () => {
                await onChanged();
                await load();
              })()
            }
          >
            Check again
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() =>
              void (async () => {
                if ((await run(() => api.withdrawLicenseRequest(pending.id))) !== undefined) {
                  await load();
                }
              })()
            }
          >
            Withdraw
          </button>
        </div>
      </div>
    );
  }

  const latest = state.requests[0];
  const verified = state.contacts.filter((contact) => contact.verified);
  const unverified = state.contacts.find((contact) => !contact.verified);
  const chosenKind = state.kinds.find((kind) => kind.id === kindId) ?? state.kinds[0];
  const chosenContact = verified.find((contact) => contact.id === contactId) ?? verified[0];

  async function addContact(e: FormEvent) {
    e.preventDefault();
    const added = await run(() => api.addContact({ kind: contactKind, value: contactValue }));
    if (added === undefined) return;
    setContactValue("");
    // A first contact makes the server user, which the server user section shows
    await onChanged();
    await load();
  }

  async function verify(e: FormEvent, contact: ReadonlyDeep<ContactSummary>) {
    e.preventDefault();
    const checked = await run(() => api.verifyContact(contact.id, code.trim()));
    if (checked === undefined) return;
    setCode("");
    setContactId(checked.contact.id);
    await load();
  }

  async function ask() {
    if (chosenKind === undefined || chosenContact === undefined) return;
    const asked = await run(() =>
      api.requestLicense({ license_kind_id: chosenKind.id, contact_id: chosenContact.id }),
    );
    if (asked !== undefined) await load();
  }

  return (
    <div className="server-ai-license__part">
      <p>You have no license here.</p>
      {latest?.status === "declined" && (
        <p className="server-ai-license__note">Your request for {latest.kind_name} was declined.</p>
      )}
      {state.kinds.length === 0 ? (
        <p className="server-ai-license__note">This server offers no licenses to ask for.</p>
      ) : (
        <>
          <h5 className="server-ai-license__subheading">Ask for a license</h5>
          <div className="server-ai-license__field">
            <label htmlFor={`${uid}-kind`}>License</label>
            <select
              id={`${uid}-kind`}
              value={chosenKind?.id ?? ""}
              onChange={(e) => setKindId(e.target.value)}
            >
              {state.kinds.map((kind) => (
                <option key={kind.id} value={kind.id}>
                  {describeLicenseKind(kind)}
                </option>
              ))}
            </select>
          </div>
          {chosenKind !== undefined && chosenKind.description !== "" && (
            <p className="server-ai-license__note">{chosenKind.description}</p>
          )}
          {verified.length > 0 && (
            <div className="server-ai-license__field">
              <label htmlFor={`${uid}-contact`}>Where an admin can reach you</label>
              <select
                id={`${uid}-contact`}
                value={chosenContact?.id ?? ""}
                onChange={(e) => setContactId(e.target.value)}
              >
                {verified.map((contact) => (
                  <option key={contact.id} value={contact.id}>
                    {contact.value}
                  </option>
                ))}
              </select>
            </div>
          )}
          {unverified !== undefined ? (
            <form className="server-ai-license__form" onSubmit={(e) => void verify(e, unverified)}>
              <label htmlFor={`${uid}-code`}>Code sent to {unverified.value}</label>
              <input
                id={`${uid}-code`}
                className="server-ai-license__input"
                type="text"
                inputMode="numeric"
                autoComplete="one-time-code"
                value={code}
                onChange={(e) => setCode(e.target.value)}
              />
              <div className="server-ai-license__actions">
                <button type="submit" disabled={busy || code.trim() === ""}>
                  Check the code
                </button>
              </div>
            </form>
          ) : (
            <form className="server-ai-license__form" onSubmit={(e) => void addContact(e)}>
              <p className="server-ai-license__note">
                {verified.length === 0
                  ? "An admin needs a way to reach you. This server sends a code to check it is yours."
                  : "Or add another; this server sends a code to check it is yours."}
              </p>
              <div className="server-ai-license__field">
                <label htmlFor={`${uid}-contact-kind`}>Kind</label>
                <select
                  id={`${uid}-contact-kind`}
                  value={contactKind}
                  onChange={(e) => {
                    const kind = ContactKind.type(e.target.value);
                    if (typeof kind === "string") setContactKind(kind);
                  }}
                >
                  {ContactKind.values.map((kind) => (
                    <option key={kind} value={kind}>
                      {KIND_WORDS[kind]}
                    </option>
                  ))}
                </select>
              </div>
              <label htmlFor={`${uid}-contact-value`}>{KIND_WORDS[contactKind]}</label>
              <input
                id={`${uid}-contact-value`}
                className="server-ai-license__input"
                type={contactKind === "email" ? "email" : "tel"}
                autoComplete={contactKind === "email" ? "email" : "tel"}
                value={contactValue}
                onChange={(e) => setContactValue(e.target.value)}
              />
              <div className="server-ai-license__actions">
                <button type="submit" disabled={busy || contactValue.trim() === ""}>
                  Send a code
                </button>
              </div>
            </form>
          )}
          <div className="server-ai-license__actions">
            <button
              type="button"
              disabled={busy || chosenContact === undefined}
              onClick={() => void ask()}
            >
              Ask for a license
            </button>
          </div>
        </>
      )}
    </div>
  );
}

/** Linking this book user to the server user another of the user's book users has. */
function LinkWithCode({ uid, api, busy, run, onChanged }: PartProps) {
  const [code, setCode] = useState("");

  async function link(e: FormEvent) {
    e.preventDefault();
    const linked = await run(() => api.link(code.trim()));
    if (linked === undefined) return;
    setCode("");
    await onChanged();
  }

  return (
    <form className="server-ai-license__form" onSubmit={(e) => void link(e)}>
      <h5 className="server-ai-license__subheading">Share another book user&apos;s license</h5>
      <p className="server-ai-license__note">
        If another of your book users has a license here, make a link code on its Servers page and
        enter it here. Both then share one server user, with its licenses.
      </p>
      <label htmlFor={`${uid}-link-code`}>Link code</label>
      <input
        id={`${uid}-link-code`}
        className="server-ai-license__input"
        type="text"
        autoComplete="off"
        autoCapitalize="characters"
        value={code}
        onChange={(e) => setCode(e.target.value)}
      />
      <div className="server-ai-license__actions">
        <button type="submit" disabled={busy || code.trim() === ""}>
          Link
        </button>
      </div>
    </form>
  );
}

/** A one-time code another of the user's book users enters to share this server user. */
function MakeLinkCode({
  api,
  busy,
  run,
  username,
}: ReadonlyDeep<{ api: ServerLicenseApi; busy: boolean; run: Run; username: string }>) {
  const [made, setMade] = useState<{ code: string; expires_at: number } | null>(null);
  return (
    <div className="server-ai-license__part">
      <p className="server-ai-license__note">
        Your server user here is {username}. Another of your book users can share it, and its
        licenses, by entering a link code.
      </p>
      {made !== null && (
        <p role="status">
          Link code: <code className="server-ai-license__code">{made.code}</code> (works once, until{" "}
          {new Date(made.expires_at).toLocaleTimeString()})
        </p>
      )}
      <div className="server-ai-license__actions">
        <button
          type="button"
          disabled={busy}
          onClick={() =>
            void (async () => {
              const code = await run(() => api.makeLinkCode());
              if (code !== undefined) setMade(code);
            })()
          }
        >
          Make a link code
        </button>
      </div>
    </div>
  );
}

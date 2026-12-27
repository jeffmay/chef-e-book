import { Companion } from "@recipe-book/shared";
import { type } from "arktype";
import type { ReadonlyDeep } from "type-fest";

/** How long one call to UpSnap may take: the wake relay has the server waiting on it. */
export const UPSNAP_TIMEOUT_MS = 1000;

/** What `auth-with-password` answers, of which only the token is wanted. */
const UpSnapLogin = Companion("UpSnapLogin", type({ token: "string > 0" }));

export type UpSnapOptions = {
  /** Where UpSnap is, such as `http://localhost:8090`. */
  url: string;
  /** A UpSnap user (not a superuser) allowed to power the device and nothing else. */
  username: string;
  password: string;
  /** The device's record id in UpSnap. */
  deviceId: string;
  fetch?: typeof fetch | undefined;
  timeoutMs?: number;
};

/**
 * Asks UpSnap to wake one device. UpSnap has no API keys, so this logs in with a password, keeps
 * the token, and logs in once more when it is refused (tokens last 14 days). `?async=true` has
 * UpSnap answer at once rather than when the device is up.
 */
export function createUpSnapWake(options: ReadonlyDeep<UpSnapOptions>): () => Promise<void> {
  const base = options.url.replace(/\/+$/, "");
  const send = options.fetch ?? globalThis.fetch;
  const timeoutMs = options.timeoutMs ?? UPSNAP_TIMEOUT_MS;
  let token: string | undefined;

  async function logIn(): Promise<string> {
    const response = await send(`${base}/api/collections/users/auth-with-password`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ identity: options.username, password: options.password }),
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!response.ok) throw new Error(`UpSnap refused the log in (${response.status}).`);
    const login = UpSnapLogin.type(await response.json());
    if (login instanceof type.errors) throw new Error("UpSnap's log in answer had no token.");
    return login.token;
  }

  const wake = (auth: string) =>
    send(`${base}/api/upsnap/wake/${encodeURIComponent(options.deviceId)}?async=true`, {
      headers: { Authorization: `Bearer ${auth}` },
      signal: AbortSignal.timeout(timeoutMs),
    });

  return async () => {
    const kept = token;
    token ??= await logIn();
    let response = await wake(token);
    // A kept token may have run out; a fresh one that is refused would only be refused again
    if (kept !== undefined && (response.status === 401 || response.status === 403)) {
      token = await logIn();
      response = await wake(token);
    }
    if (!response.ok) throw new Error(`UpSnap would not wake the device (${response.status}).`);
  };
}

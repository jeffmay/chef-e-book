import {
  appendAccountEntries,
  approveDeviceRequest,
  getAccountLogYarray,
  getSyncFailuresYmap,
  linkServer as linkServerFlow,
  logIn as logInFlow,
  readDeviceRequest,
  readUserAccount,
  SERVER_ORIGIN,
  syncUserDoc,
  type AccountChange,
  type DeviceKey,
  type DeviceRequest,
  type FlowStep,
  type PasskeyAuthenticator,
  type ServerUrl,
  type ServerUserSummary,
  type SignedAccountEntry,
  type UserAccount,
  type UserId,
  type UserServerApi,
} from "@recipe-book/shared";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ReadonlyDeep } from "type-fest";
import type * as Y from "yjs";
import { browserPasskeys, discoverServer, userServerApi } from "../server/userServerClient.ts";
import { signAccountChanges } from "../storage/userDatabases.ts";

/** Where this device stands with one linked server. */
export type ServerStatus =
  | { state: "idle" }
  | { state: "syncing" }
  | { state: "synced"; at: number }
  /** No session here (never logged in on this device, logged out, or expired): log in. */
  | { state: "logged_out" }
  /** The server refused this device's update; the reason is also kept as a sync failure. */
  | { state: "refused"; message: string }
  /** The server's copy did not pass this device's checks. */
  | { state: "invalid"; message: string }
  | { state: "unavailable"; message: string };

/** A new device asking to join the account, as one of the user's servers holds it. */
export type DeviceRequestView = {
  request: DeviceRequest;
  device: DeviceKey;
  requested_at: number;
};

export type LinkedServer = {
  server: ServerUrl;
  status: ServerStatus;
  /** New devices waiting for approval (only listed on a device that can approve them). */
  device_requests: DeviceRequestView[];
  /**
   * The server user the user is linked to there (`null`: none), which says whether they have a
   * Server AI license. `undefined` until the server has said, or while logged out.
   */
  server_user?: ServerUserSummary | null;
  /**
   * Why the server user could not be read the last time it was asked for (not `404`, which means
   * the server has none). Set instead of `server_user`, so an answer from before is not shown as
   * if it still held, until a check works.
   */
  server_user_error?: string;
};

/** What the last request for a server's server user found. */
type ServerUserLookup =
  { state: "known"; server_user: ServerUserSummary | null } | { state: "failed"; error: string };

/** Why an action failed, ready to show; `step` says which part. */
export type ServerActionError = { step: FlowStep | "address"; message: string };

export interface LinkedServersStore {
  servers: LinkedServer[];
  /** The API of a server, acting for this user (one per server, so its session is shared). */
  apiFor: (server: ServerUrl) => UserServerApi;
  /**
   * Whether the user has a Server AI license on any linked server: `true` once one says so, `false`
   * once every server has said not, `undefined` until then.
   */
  licensed: boolean | undefined;
  /** Asks a server again for the user's server user (after linking it or asking for a license). */
  refreshServerUser: (server: ServerUrl) => Promise<void>;
  /** Syncs the account with every linked server now (it also syncs on every change and on focus). */
  syncNow: () => void;
  /** Joins the server at `address` with a username and a new passkey, and links it. */
  linkServer: (
    address: string,
    username: string,
    passkeyName?: string,
  ) => Promise<ServerActionError | null>;
  logIn: (server: ServerUrl) => Promise<ServerActionError | null>;
  logOut: (server: ServerUrl) => Promise<void>;
  /** Unlinks a server (signed into the account, so every device and server learns of it). */
  unlinkServer: (server: ServerUrl) => Promise<ServerActionError | null>;
  approveDevice: (request: ReadonlyDeep<DeviceRequestView>) => Promise<ServerActionError | null>;
  declineDevice: (
    server: ServerUrl,
    request: ReadonlyDeep<DeviceRequestView>,
  ) => Promise<ServerActionError | null>;
}

/** What the hook talks to; tests swap in fakes. */
export type LinkedServersDeps = {
  /** The server's API, acting for `userId` (so another user's session cookie is never used). */
  apiFor: (server: ServerUrl, userId: UserId) => UserServerApi;
  authenticator: PasskeyAuthenticator;
  discover: typeof discoverServer;
  sign: (
    doc: Y.Doc,
    userId: UserId,
    changes: ReadonlyDeep<AccountChange[]>,
  ) => Promise<SignedAccountEntry[]>;
  now: () => number;
};

const BROWSER_DEPS: LinkedServersDeps = {
  apiFor: userServerApi,
  authenticator: browserPasskeys,
  discover: discoverServer,
  sign: signAccountChanges,
  now: () => Date.now(),
};

function messageOf(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

/**
 * Keeps the user's account in step with every server it links. It syncs when the account first
 * loads, whenever it changes on this device, when the page comes back into view, and on
 * `syncNow`. A server's refusal is kept on the account (by `syncUserDoc`), and since that changes
 * the account, the other servers are synced once more so every device can see it.
 */
export function useLinkedServers(
  doc: Y.Doc,
  userId: UserId,
  account: ReadonlyDeep<UserAccount> | undefined,
  deviceOnAccount: boolean,
  deps: LinkedServersDeps = BROWSER_DEPS,
): LinkedServersStore {
  const depsRef = useRef(deps);
  const [statuses, setStatuses] = useState<ReadonlyMap<ServerUrl, ServerStatus>>(new Map());
  const [requests, setRequests] = useState<ReadonlyMap<ServerUrl, DeviceRequestView[]>>(new Map());
  const [serverUsers, setServerUsers] = useState<ReadonlyMap<ServerUrl, ServerUserLookup>>(
    new Map(),
  );
  const apis = useRef(new Map<ServerUrl, UserServerApi>());
  const linked = account?.servers;
  const linkedKey = (linked ?? []).join(" ");
  const loaded = account !== undefined;
  const canApprove = useRef(deviceOnAccount);
  useEffect(() => {
    canApprove.current = deviceOnAccount;
  }, [deviceOnAccount]);

  const apiFor = useCallback(
    (server: ServerUrl) => {
      let api = apis.current.get(server);
      if (api === undefined) {
        api = depsRef.current.apiFor(server, userId);
        apis.current.set(server, api);
      }
      return api;
    },
    [userId],
  );

  const setStatus = useCallback((server: ServerUrl, status: ServerStatus) => {
    setStatuses((prev) => new Map(prev).set(server, status));
  }, []);

  const refreshRequests = useCallback(
    async (server: ServerUrl) => {
      if (!canApprove.current) return;
      const reply = await apiFor(server).deviceRequests();
      if (!reply.ok) return;
      const views: DeviceRequestView[] = [];
      for (const request of reply.value.requests) {
        const payload = readDeviceRequest(request);
        if (typeof payload === "string" || payload.user_id !== userId) continue;
        views.push({ request, device: payload.device, requested_at: payload.requested_at });
      }
      setRequests((prev) => new Map(prev).set(server, views));
    },
    [apiFor, userId],
  );

  const refreshServerUser = useCallback(
    async (server: ServerUrl) => {
      const reply = await apiFor(server).serverUser();
      // A server without server users (no admin database) answers 404: it has no licenses
      const lookup: ServerUserLookup = reply.ok
        ? { state: "known", server_user: reply.value.server_user }
        : reply.status === 404
          ? { state: "known", server_user: null }
          : { state: "failed", error: reply.error };
      if (lookup.state === "failed") {
        console.warn(`Could not read the server user on ${server}:`, lookup.error);
      }
      setServerUsers((prev) => new Map(prev).set(server, lookup));
    },
    [apiFor],
  );

  const syncOne = useCallback(
    async (server: ServerUrl) => {
      setStatus(server, { state: "syncing" });
      const outcome = await syncUserDoc({
        api: apiFor(server),
        doc,
        user_id: userId,
        now: depsRef.current.now(),
      });
      setStatus(
        server,
        outcome.status === "synced"
          ? { state: "synced", at: depsRef.current.now() }
          : outcome.status === "logged_out"
            ? { state: "logged_out" }
            : { state: outcome.status, message: outcome.message },
      );
      if (outcome.status === "synced") {
        await refreshRequests(server);
        await refreshServerUser(server);
      }
      return outcome;
    },
    [apiFor, doc, userId, setStatus, refreshRequests, refreshServerUser],
  );

  // One pass at a time; a request made during a pass runs one more pass after it.
  const running = useRef<Promise<void> | null>(null);
  const again = useRef(false);
  const syncAll = useCallback((): Promise<void> => {
    if (running.current !== null) {
      again.current = true;
      return running.current;
    }
    const pass = async () => {
      do {
        again.current = false;
        const servers = readServers(doc, userId);
        const failuresBefore = failureState(doc);
        const refused = new Set<ServerUrl>();
        for (const server of servers) {
          const outcome = await syncOne(server);
          if (outcome.status === "refused") refused.add(server);
        }
        // A sync failure is stored in the account document, so every device can show it, and a
        // server only learns of it by syncing again. When one is recorded (or cleared) during this
        // pass, the servers synced before it have not seen it: sync them once more. This settles:
        // failure ids are stable, so recording the same failure again replaces it rather than
        // changing the state, and a server that refused this pass is skipped (it would only refuse
        // again).
        if (failureState(doc) !== failuresBefore) {
          for (const server of servers) if (!refused.has(server)) await syncOne(server);
        }
      } while (again.current);
    };
    running.current = pass().finally(() => {
      running.current = null;
    });
    return running.current;
  }, [doc, userId, syncOne]);

  // Sync once the account has loaded, and again whenever the linked servers change.
  useEffect(() => {
    if (loaded) void syncAll();
  }, [loaded, linkedKey, syncAll]);

  // Sync after every change made on this device (a server's own writes use SERVER_ORIGIN).
  useEffect(() => {
    const log = getAccountLogYarray(doc);
    const failures = getSyncFailuresYmap(doc);
    const onChange = (_event: unknown, transaction: Y.Transaction) => {
      if (transaction.origin !== SERVER_ORIGIN && transaction.local) void syncAll();
    };
    log.observe(onChange);
    failures.observe(onChange);
    return () => {
      log.unobserve(onChange);
      failures.unobserve(onChange);
    };
  }, [doc, syncAll]);

  // Coming back to the page is when another device's request is most likely to be waiting.
  useEffect(() => {
    const onVisible = () => {
      if (document.visibilityState === "visible") void syncAll();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, [syncAll]);

  const sign = useCallback(
    (changes: ReadonlyDeep<AccountChange[]>) => depsRef.current.sign(doc, userId, changes),
    [doc, userId],
  );

  const linkServer = useCallback(
    async (address: string, username: string, passkeyName?: string) => {
      const found = await depsRef.current.discover(address);
      if (!found.ok) return { step: "address" as const, message: found.message };
      const result = await linkServerFlow({
        api: apiFor(found.server),
        authenticator: depsRef.current.authenticator,
        sign,
        doc,
        user_id: userId,
        username,
        ...(passkeyName !== undefined && { passkey_name: passkeyName }),
      });
      if (!result.ok) return { step: result.step, message: result.message };
      setStatus(found.server, { state: "synced", at: depsRef.current.now() });
      // Linking changed the account: tell the other servers.
      void syncAll();
      return null;
    },
    [apiFor, sign, doc, userId, setStatus, syncAll],
  );

  const logIn = useCallback(
    async (server: ServerUrl) => {
      const result = await logInFlow({
        api: apiFor(server),
        authenticator: depsRef.current.authenticator,
        ...(account?.username !== undefined && { username: account.username }),
      });
      if (!result.ok) return { step: result.step, message: result.message };
      if (result.user_id !== userId) {
        await apiFor(server).logout();
        return {
          step: "passkey" as const,
          message: "That passkey belongs to another user. Use this user's passkey.",
        };
      }
      await syncOne(server);
      return null;
    },
    [apiFor, account?.username, userId, syncOne],
  );

  const logOut = useCallback(
    async (server: ServerUrl) => {
      await apiFor(server).logout();
      setStatus(server, { state: "logged_out" });
      setRequests((prev) => new Map(prev).set(server, []));
      setServerUsers((prev) => {
        const next = new Map(prev);
        next.delete(server);
        return next;
      });
    },
    [apiFor, setStatus],
  );

  const unlinkServer = useCallback(
    async (server: ServerUrl) => {
      try {
        appendAccountEntries(doc, await sign([{ change_type: "unlink_server", server }]));
      } catch (e) {
        return { step: "account" as const, message: messageOf(e) };
      }
      // The server being unlinked hears of it too, before this device stops syncing with it.
      await syncUserDoc({ api: apiFor(server), doc, user_id: userId });
      await apiFor(server).logout();
      return null;
    },
    [sign, doc, apiFor, userId],
  );

  const approveDevice = useCallback(
    async (view: ReadonlyDeep<DeviceRequestView>) => {
      const result = await approveDeviceRequest({
        user_id: userId,
        request: view.request,
        sign,
        doc,
      });
      // Approving changes the account, which syncs it (and drops the request on each server).
      return result.ok ? null : { step: result.step, message: result.message };
    },
    [userId, sign, doc],
  );

  const declineDevice = useCallback(
    async (server: ServerUrl, view: ReadonlyDeep<DeviceRequestView>) => {
      const reply = await apiFor(server).deleteDeviceRequest(view.device.device_id);
      if (!reply.ok && reply.status !== 404) {
        return { step: "device_request" as const, message: reply.error };
      }
      setRequests((prev) =>
        new Map(prev).set(
          server,
          (prev.get(server) ?? []).filter((r) => r.device.device_id !== view.device.device_id),
        ),
      );
      return null;
    },
    [apiFor],
  );

  const servers = useMemo(
    () =>
      (linked ?? []).map((server): LinkedServer => ({
        server,
        status: statuses.get(server) ?? { state: "idle" },
        device_requests: deviceOnAccount ? (requests.get(server) ?? []) : [],
        ...serverUserFields(serverUsers.get(server)),
      })),
    [linked, statuses, requests, deviceOnAccount, serverUsers],
  );

  return {
    servers,
    licensed: licensedOn(servers),
    refreshServerUser,
    apiFor,
    syncNow: () => void syncAll(),
    linkServer,
    logIn,
    logOut,
    unlinkServer,
    approveDevice,
    declineDevice,
  };
}

/** A `LinkedServer`'s `server_user` or `server_user_error`, from what was last found. */
function serverUserFields(
  lookup: ServerUserLookup | undefined,
): Pick<LinkedServer, "server_user" | "server_user_error"> {
  switch (lookup?.state) {
    case undefined:
      return {};
    case "known":
      return { server_user: lookup.server_user };
    case "failed":
      return { server_user_error: lookup.error };
  }
}

/**
 * Whether the user has a Server AI license on any of `servers`: `true` once one says so, `false`
 * once every one has said not (or there are none), `undefined` while any has not said.
 */
export function licensedOn(servers: ReadonlyDeep<LinkedServer[]>): boolean | undefined {
  if (servers.some((entry) => entry.server_user?.licensed === true)) return true;
  return servers.every((entry) => entry.server_user !== undefined) ? false : undefined;
}

function readServers(doc: Y.Doc, userId: UserId): ServerUrl[] {
  return readUserAccount(doc, userId)?.servers ?? [];
}

/** A string that changes whenever the stored sync failures do. */
function failureState(doc: Y.Doc): string {
  return JSON.stringify([...getSyncFailuresYmap(doc).entries()]);
}

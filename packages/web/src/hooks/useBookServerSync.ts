import {
  getBookAccessYmap,
  mirroredRole,
  readAllBookAccessMirrors,
  SERVER_ORIGIN,
  syncBookDoc,
  type AccessRequest,
  type AccessRequestId,
  type BookAccess,
  type BookAccessResponse,
  type BookRole,
  type RecipeBookId,
  type ServerUrl,
  type UserId,
  type UserServerApi,
} from "@recipe-book/shared";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type * as Y from "yjs";
import { userServerApi } from "../server/userServerClient.ts";

/** Where the open book stands with one of the user's servers. */
export type BookServerStatus =
  | { state: "idle" }
  | { state: "syncing" }
  | { state: "synced"; role: BookRole; at: number }
  /** The book is on the server, and the user has no role on it there. */
  | { state: "no_role" }
  | { state: "logged_out" }
  | { state: "refused"; message: string }
  | { state: "unavailable"; message: string };

/** One of the user's linked servers, as the open book sees it. */
export type BookServer = {
  server: ServerUrl;
  /** Whether the book is on this server (someone has synced it there). */
  on_server: boolean;
  status: BookServerStatus;
  /** The access list the server last mirrored into the book (display only). */
  access: BookAccess | undefined;
  /** The user's role there, as the mirror last said. */
  role: BookRole | undefined;
  /** The user's own request waiting there, if any. */
  my_request: AccessRequest | undefined;
};

/** Why an action failed, ready to show, or `null`. */
export type BookActionResult = string | null;

export interface BookServerSyncStore {
  servers: BookServer[];
  /** Requests waiting on servers where the user is an owner (they can approve them). */
  pendingRequests: number;
  syncNow: () => void;
  /** Puts the book on a server it is not on yet; the user becomes its owner there. */
  shareTo: (server: ServerUrl) => Promise<BookActionResult>;
  requestRole: (server: ServerUrl, role: BookRole) => Promise<BookActionResult>;
  withdrawRequest: (server: ServerUrl, requestId: AccessRequestId) => Promise<BookActionResult>;
  approve: (
    server: ServerUrl,
    requestId: AccessRequestId,
    role: BookRole,
  ) => Promise<BookActionResult>;
  decline: (server: ServerUrl, requestId: AccessRequestId) => Promise<BookActionResult>;
  /** The book's owners on a server, to show someone with no role who to ask. */
  owners: (server: ServerUrl) => Promise<{ name: string }[] | string>;
  /** The members (with names) and requests, for a member. */
  access: (server: ServerUrl) => Promise<BookAccessResponse | string>;
}

export type BookServerSyncDeps = {
  apiFor: (server: ServerUrl, userId: UserId) => UserServerApi;
  now: () => number;
  /** How long after the last edit here to send it. */
  debounceMs: number;
  /** How often to fetch others' edits while the page is in view; 0 never. */
  pollMs: number;
};

const BROWSER_DEPS: BookServerSyncDeps = {
  apiFor: userServerApi,
  now: () => Date.now(),
  debounceMs: 2_000,
  pollMs: 30_000,
};

/** The servers whose access lists the book carries: the servers it is on. */
function serversOf(doc: Y.Doc): Set<string> {
  return new Set(readAllBookAccessMirrors(doc).keys());
}

/**
 * Keeps the open book in sync with each of the user's linked servers that it is on (any server
 * whose access list the book carries; a server is added with `shareTo`). It syncs once the book has
 * loaded, a moment after edits made here, when the page comes back into view, every `pollMs` while
 * in view, and on `syncNow`; one pass at a time.
 *
 * It also asks for roles and approves requests. The server's copy of the book holds the access list
 * (written there on every change), so a sync after each action shows the result.
 */
export function useBookServerSync(
  doc: Y.Doc,
  whenSynced: Promise<unknown>,
  bookId: RecipeBookId,
  userId: UserId,
  linked: readonly ServerUrl[] | undefined,
  deps: BookServerSyncDeps = BROWSER_DEPS,
): BookServerSyncStore {
  const depsRef = useRef(deps);
  const [statuses, setStatuses] = useState<ReadonlyMap<ServerUrl, BookServerStatus>>(new Map());
  // The mirrors change only through syncs (SERVER_ORIGIN); a counter re-reads them.
  const [mirrorVersion, setMirrorVersion] = useState(0);
  const [loaded, setLoaded] = useState(false);
  // Someone with no role cannot sync the book, so their own request reaches them only in the
  // server's answer to it (or in the mirror, once an owner on this device syncs). Kept until they
  // withdraw it or gain a role; a reload forgets it, and asking again replaces it on the server.
  const [asked, setAsked] = useState<ReadonlyMap<ServerUrl, AccessRequest>>(new Map());
  const apis = useRef(new Map<ServerUrl, UserServerApi>());
  const linkedRef = useRef(linked ?? []);
  useEffect(() => {
    linkedRef.current = linked ?? [];
  }, [linked]);
  const linkedKey = (linked ?? []).join(" ");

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

  const setStatus = useCallback((server: ServerUrl, status: BookServerStatus) => {
    setStatuses((prev) => new Map(prev).set(server, status));
  }, []);

  const syncOne = useCallback(
    async (server: ServerUrl) => {
      setStatus(server, { state: "syncing" });
      const outcome = await syncBookDoc({
        api: apiFor(server),
        doc,
        book_id: bookId,
        user_id: userId,
      });
      setStatus(
        server,
        outcome.status === "synced"
          ? { state: "synced", role: outcome.role, at: depsRef.current.now() }
          : outcome.status === "refused" || outcome.status === "unavailable"
            ? { state: outcome.status, message: outcome.message }
            : { state: outcome.status },
      );
      return outcome;
    },
    [apiFor, doc, bookId, userId, setStatus],
  );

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
        const on = serversOf(doc);
        for (const server of linkedRef.current) if (on.has(server)) await syncOne(server);
      } while (again.current);
    };
    running.current = pass().finally(() => {
      running.current = null;
    });
    return running.current;
  }, [doc, syncOne]);

  useEffect(() => {
    let cancelled = false;
    void whenSynced.then(() => {
      if (!cancelled) setLoaded(true);
    });
    return () => {
      cancelled = true;
    };
  }, [whenSynced]);

  // Sync once the book has loaded, and again whenever the linked servers change.
  useEffect(() => {
    if (loaded) void syncAll();
  }, [loaded, linkedKey, syncAll]);

  // Edits made here are sent a moment after the last one, so typing is not a request per key.
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const onUpdate = (_update: Uint8Array, origin: unknown, _doc: Y.Doc, tr: Y.Transaction) => {
      if (!tr.local || origin === SERVER_ORIGIN) return;
      clearTimeout(timer);
      timer = setTimeout(() => void syncAll(), depsRef.current.debounceMs);
    };
    doc.on("update", onUpdate);
    return () => {
      clearTimeout(timer);
      doc.off("update", onUpdate);
    };
  }, [doc, syncAll]);

  // Others' edits: when the page comes back into view, and now and then while it is.
  useEffect(() => {
    const onVisible = () => {
      if (document.visibilityState === "visible") void syncAll();
    };
    document.addEventListener("visibilitychange", onVisible);
    const { pollMs } = depsRef.current;
    const poll =
      pollMs > 0
        ? setInterval(() => {
            if (document.visibilityState === "visible") void syncAll();
          }, pollMs)
        : undefined;
    return () => {
      document.removeEventListener("visibilitychange", onVisible);
      clearInterval(poll);
    };
  }, [syncAll]);

  useEffect(() => {
    const map = getBookAccessYmap(doc);
    const onChange = () => setMirrorVersion((v) => v + 1);
    map.observe(onChange);
    return () => map.unobserve(onChange);
  }, [doc]);

  /** Runs a server action, then syncs that server so the book's mirror shows the result. */
  const act = useCallback(
    async (
      server: ServerUrl,
      action: (api: UserServerApi) => Promise<{ ok: true } | { ok: false; error: string }>,
    ): Promise<BookActionResult> => {
      const result = await action(apiFor(server));
      if (!result.ok) return result.error;
      await syncOne(server);
      return null;
    },
    [apiFor, syncOne],
  );

  const shareTo = useCallback(
    async (server: ServerUrl) => {
      const outcome = await syncOne(server);
      switch (outcome.status) {
        case "synced":
          return null;
        case "no_role":
          return "This book is already on that server, and you have no role on it there.";
        case "logged_out":
          return "Log in to that server first (on the Servers page).";
        default:
          return outcome.message;
      }
    },
    [syncOne],
  );

  const forget = useCallback((server: ServerUrl) => {
    setAsked((prev) => {
      const next = new Map(prev);
      next.delete(server);
      return next;
    });
  }, []);
  const requestRole = useCallback(
    (server: ServerUrl, role: BookRole) =>
      act(server, async (api) => {
        const reply = await api.requestRole(bookId, role);
        if (reply.ok) setAsked((prev) => new Map(prev).set(server, reply.value));
        return reply;
      }),
    [act, bookId],
  );
  const withdrawRequest = useCallback(
    (server: ServerUrl, requestId: AccessRequestId) =>
      act(server, async (api) => {
        const reply = await api.declineRequest(bookId, requestId);
        if (reply.ok) forget(server);
        return reply;
      }),
    [act, bookId, forget],
  );
  const approve = useCallback(
    (server: ServerUrl, requestId: AccessRequestId, role: BookRole) =>
      act(server, (api) => api.approveRequest(bookId, requestId, role)),
    [act, bookId],
  );
  const decline = useCallback(
    (server: ServerUrl, requestId: AccessRequestId) =>
      act(server, (api) => api.declineRequest(bookId, requestId)),
    [act, bookId],
  );
  const owners = useCallback(
    async (server: ServerUrl) => {
      const reply = await apiFor(server).bookOwners(bookId);
      if (!reply.ok) return reply.error;
      return reply.value.owners.map((o) => ({ name: o.name ?? o.username ?? o.user_id }));
    },
    [apiFor, bookId],
  );
  const access = useCallback(
    async (server: ServerUrl) => {
      const reply = await apiFor(server).bookAccess(bookId);
      return reply.ok ? reply.value : reply.error;
    },
    [apiFor, bookId],
  );

  const servers = useMemo(() => {
    void mirrorVersion;
    const mirrors = readAllBookAccessMirrors(doc);
    return (linked ?? []).map((server): BookServer => {
      const mirror = mirrors.get(server);
      const status = statuses.get(server) ?? { state: "idle" };
      const synced = status.state === "synced" ? status.role : undefined;
      const role = synced ?? mirroredRole(mirror, userId);
      const mirrored = Object.values(mirror?.requests ?? {}).find((r) => r.user_id === userId);
      return {
        server,
        on_server: mirror !== undefined,
        status,
        access: mirror,
        role,
        my_request: role === undefined ? (mirrored ?? asked.get(server)) : undefined,
      };
    });
  }, [doc, linked, statuses, mirrorVersion, userId, asked]);

  const pendingRequests = useMemo(
    () =>
      servers.reduce(
        (count, s) =>
          s.role === "owner" ? count + Object.keys(s.access?.requests ?? {}).length : count,
        0,
      ),
    [servers],
  );

  return {
    servers,
    pendingRequests,
    syncNow: () => void syncAll(),
    shareTo,
    requestRole,
    withdrawRequest,
    approve,
    decline,
    owners,
    access,
  };
}

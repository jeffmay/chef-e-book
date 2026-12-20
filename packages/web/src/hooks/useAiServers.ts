import type { ServerUrl } from "@recipe-book/shared";
import { useCallback, useMemo } from "react";
import { useOptionalCurrentUser } from "../contexts/userContext.ts";
import { type ServerAi, serverAi } from "../server/serverAiClient.ts";

/** The servers the user links, and their AI. */
export type AiServers = {
  servers: readonly ServerUrl[];
  /** The one of `servers` AI requests go to; `undefined` with none linked or none chosen. */
  active: ServerUrl | undefined;
  /** Goes up when a server comes back (logged in, or reachable again), so it is asked again. */
  reconnections: number;
  /** Server AI on one of `servers`, acting for the user. */
  aiFor: (server: ServerUrl) => ServerAi;
  /** Records why AI could not be used on a server, and opens the Servers menu to show it. */
  reportFailure: (server: ServerUrl, message: string) => void;
};

/**
 * The user's linked servers, which are where server AI runs. None outside a signed-in shell. The
 * answer only changes when the linked servers or the chosen one do, or one comes back, not on every
 * sync.
 */
export function useAiServers(): AiServers {
  const user = useOptionalCurrentUser();
  const linked = user?.servers.servers;
  const apiFor = user?.servers.apiFor;
  const active = user?.servers.aiServer;
  const reconnections = user?.servers.reconnections ?? 0;
  const report = user?.servers.reportAiFailure;
  const key = (linked ?? []).map((entry) => entry.server).join(" ");
  // eslint-disable-next-line react-hooks/exhaustive-deps -- `key` names exactly these servers
  const servers = useMemo(() => (linked ?? []).map((entry) => entry.server), [key]);
  // One `ServerAi` per server, made again only when the API behind it changes
  const aiFor = useMemo(() => {
    const cache = new Map<ServerUrl, ServerAi>();
    return (server: ServerUrl) => {
      if (apiFor === undefined) throw new Error("There is no user to run server AI for.");
      let ai = cache.get(server);
      if (ai === undefined) {
        ai = serverAi(apiFor(server));
        cache.set(server, ai);
      }
      return ai;
    };
  }, [apiFor]);
  const reportFailure = useCallback(
    (server: ServerUrl, message: string) => report?.(server, message),
    [report],
  );
  return useMemo(
    () => ({ servers, active, reconnections, aiFor, reportFailure }),
    [servers, active, reconnections, aiFor, reportFailure],
  );
}

import type { ServerUrl } from "@recipe-book/shared";
import { useMemo } from "react";
import { useOptionalCurrentUser } from "../contexts/userContext.ts";
import { type ServerAi, serverAi } from "../server/serverAiClient.ts";

/** The servers the user links, and their AI. */
export type AiServers = {
  servers: readonly ServerUrl[];
  /** Server AI on one of `servers`, acting for the user. */
  aiFor: (server: ServerUrl) => ServerAi;
};

/**
 * The user's linked servers, which are where server AI runs. None outside a signed-in shell. The
 * list only changes when the linked servers do, not when one of them syncs.
 */
export function useAiServers(): AiServers {
  const user = useOptionalCurrentUser();
  const linked = user?.servers.servers;
  const apiFor = user?.servers.apiFor;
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
  return useMemo(() => ({ servers, aiFor }), [servers, aiFor]);
}

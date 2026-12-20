import type { AiStatusResponse, ServerUrl } from "@recipe-book/shared";
import { useCallback, useEffect, useMemo, useState } from "react";
import type { ReadonlyDeep } from "type-fest";
import type { ServerAi } from "../server/serverAiClient.ts";
import type { AiServers } from "./useAiServers.ts";

/** Whether a linked server can run AI for the user now. */
export type AiServerChoice =
  | { server: ServerUrl; state: "checking" }
  | {
      server: ServerUrl;
      state: "ready";
      status: AiStatusResponse;
      /** The licenses it runs under, in words; `null` where none is needed. */
      license: string | null;
    }
  /** `reason` is shown after the server's name, so it does not name the server again. */
  | { server: ServerUrl; state: "unusable"; reason: string };

export type ServerAiStatus = {
  /** The server AI requests go to, and whether it can run AI now; `null` when there is none. */
  choice: AiServerChoice | null;
  /** Asks again. Absent when there is no server to ask. */
  recheck?: () => void;
};

/**
 * `message` as it reads after the server's name. A message this app wrote about the server
 * ("<server> answered 502.", "<server> could not be reached: Failed to fetch") starts with "It"
 * instead, and an unreachable server's browser detail, which nobody can act on, is left out (it is
 * logged). The server's own words are kept as they are.
 */
export function besideServerName(server: ServerUrl, message: string): string {
  const prefix = `${server} `;
  if (!message.startsWith(prefix)) return message;
  const rest = message.slice(prefix.length);
  return rest.startsWith("could not be reached") ? "It could not be reached." : `It ${rest}`;
}

/** Asks one server whether it can run AI, and when it needs a license, whether the user has one. */
async function checkServer(ai: ServerAi, signal: AbortSignal): Promise<AiServerChoice> {
  const { server } = ai;
  const status = await ai.status(signal);
  if (!status.available) {
    if (status.reason === undefined) {
      return { server, state: "unusable", reason: "Its AI is not available." };
    }
    return unusable(server, status.reason);
  }
  if (status.license_required !== true) return { server, state: "ready", status, license: null };
  const mine = await ai.serverUser();
  if (!mine.ok) {
    return mine.reason === "logged_out"
      ? {
          server,
          state: "unusable",
          reason: "Log in to it again from the Servers menu to use its AI.",
        }
      : unusable(server, mine.message);
  }
  const user = mine.value.server_user;
  if (user === null || !user.licensed) {
    return {
      server,
      state: "unusable",
      reason: "You have no Server AI license there. Ask for one on the Servers page.",
    };
  }
  const license = user.licenses
    .map((running) => `${running.kind_name} (${running.group_name})`)
    .join(", ");
  return { server, state: "ready", status, license };
}

/** A server that cannot run AI for the user, for `message`, which is logged in full. */
function unusable(server: ServerUrl, message: string): AiServerChoice {
  const reason = besideServerName(server, message);
  if (reason !== message) console.warn(`Server AI on ${server}:`, message);
  return { server, state: "unusable", reason };
}

/**
 * Whether the server AI requests go to can run AI for the user, asked when mounted, when that
 * server changes or comes back, and on `recheck`.
 */
export function useServerAiStatus(aiServers: ReadonlyDeep<AiServers>): ServerAiStatus {
  const { active, aiFor, reconnections } = aiServers;
  const [answer, setAnswer] = useState<AiServerChoice | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (active === undefined) return;
    const controller = new AbortController();
    void checkServer(aiFor(active), controller.signal).then((choice) => {
      if (!controller.signal.aborted) setAnswer(choice);
    });
    return () => controller.abort();
  }, [active, aiFor, reconnections, attempt]);

  const recheck = useCallback(() => {
    setAnswer(null);
    setAttempt((previous) => previous + 1);
  }, []);

  const choice = useMemo(
    (): AiServerChoice | null =>
      active === undefined
        ? null
        : answer?.server === active
          ? answer
          : { server: active, state: "checking" },
    [active, answer],
  );
  return { choice, ...(active !== undefined && { recheck }) };
}

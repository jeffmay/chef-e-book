import type { AiStatusResponse, ServerUrl } from "@recipe-book/shared";
import { useCallback, useEffect, useMemo, useState } from "react";
import type { ReadonlyDeep } from "type-fest";
import type { ServerAi } from "../server/serverAiClient.ts";
import type { AiServers } from "./useAiServers.ts";

/** Whether one linked server can run AI for the user now. */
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
  /** One per linked server, in the account's order. */
  choices: AiServerChoice[];
  /** Asks again. Absent when no server is linked, as there is nothing to ask. */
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
      ? { server, state: "unusable", reason: "Log in to it again on your profile to use its AI." }
      : unusable(server, mine.message);
  }
  const user = mine.value.server_user;
  if (user === null || !user.licensed) {
    return {
      server,
      state: "unusable",
      reason: "You have no Server AI license there. Ask for one on your profile.",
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
 * Whether each linked server can run AI for the user, asked when mounted and again on `recheck`.
 * Each server's answer shows as soon as it comes.
 */
export function useServerAiStatus(aiServers: ReadonlyDeep<AiServers>): ServerAiStatus {
  const { servers, aiFor } = aiServers;
  const [answers, setAnswers] = useState<ReadonlyMap<ServerUrl, AiServerChoice>>(new Map());
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    for (const server of servers) {
      void checkServer(aiFor(server), controller.signal).then((choice) => {
        if (!controller.signal.aborted) setAnswers((prev) => new Map(prev).set(server, choice));
      });
    }
    return () => controller.abort();
  }, [servers, aiFor, attempt]);

  const recheck = useCallback(() => {
    setAnswers(new Map());
    setAttempt((previous) => previous + 1);
  }, []);

  const choices = useMemo(
    () =>
      servers.map((server): AiServerChoice => answers.get(server) ?? { server, state: "checking" }),
    [servers, answers],
  );
  return { choices, ...(servers.length > 0 && { recheck }) };
}

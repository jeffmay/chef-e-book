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
  | { server: ServerUrl; state: "unusable"; reason: string };

export type ServerAiStatus = {
  /** One per linked server, in the account's order. */
  choices: AiServerChoice[];
  /** Asks again. Absent when no server is linked, as there is nothing to ask. */
  recheck?: () => void;
};

/** Asks one server whether it can run AI, and when it needs a license, whether the user has one. */
async function checkServer(ai: ServerAi, signal: AbortSignal): Promise<AiServerChoice> {
  const { server } = ai;
  const status = await ai.status(signal);
  if (!status.available) {
    return { server, state: "unusable", reason: status.reason ?? "Its AI is not available." };
  }
  if (status.license_required !== true) return { server, state: "ready", status, license: null };
  const mine = await ai.serverUser();
  if (!mine.ok) return { server, state: "unusable", reason: mine.message };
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

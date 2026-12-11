import type { AiStatusResponse } from "@recipe-book/shared";
import { useCallback, useEffect, useState } from "react";
import { SERVER_URL } from "../config.ts";
import { fetchAiStatus } from "../server/serverAiClient.ts";

const NOT_CONFIGURED: AiStatusResponse = {
  available: false,
  engine: "none",
  reason: "No server is configured (VITE_SERVER_URL).",
};

export type ServerAiStatus = {
  /** `null` while the answer is on its way. */
  status: AiStatusResponse | null;
  /** Asks again. Absent when no server is configured, as there is nothing to ask. */
  recheck?: () => void;
};

/**
 * Whether the server can run AI requests, asked when mounted and again on `recheck`. With no server
 * configured the answer is known at once.
 */
export function useServerAiStatus(serverUrl: string | undefined = SERVER_URL): ServerAiStatus {
  const [status, setStatus] = useState<AiStatusResponse | null>(
    serverUrl === undefined ? NOT_CONFIGURED : null,
  );
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (serverUrl === undefined) return;
    const controller = new AbortController();
    void fetchAiStatus(controller.signal).then((answer) => {
      if (!controller.signal.aborted) setStatus(answer);
    });
    return () => controller.abort();
  }, [serverUrl, attempt]);

  const recheck = useCallback(() => {
    setStatus(null);
    setAttempt((previous) => previous + 1);
  }, []);

  return { status, ...(serverUrl !== undefined && { recheck }) };
}

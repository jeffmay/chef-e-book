import type { AiStatusResponse } from "@recipe-book/shared";
import { useEffect, useState } from "react";
import { SERVER_URL } from "../config.ts";
import { fetchAiStatus } from "../server/serverAiClient.ts";

const NOT_CONFIGURED: AiStatusResponse = {
  available: false,
  engine: "none",
  reason: "No server is configured (VITE_SERVER_URL).",
};

/**
 * Whether the server can run AI requests, asked once when mounted. `null` while the answer is on
 * its way. With no server configured the answer is known at once.
 */
export function useServerAiStatus(serverUrl: string | undefined = SERVER_URL) {
  const [status, setStatus] = useState<AiStatusResponse | null>(
    serverUrl === undefined ? NOT_CONFIGURED : null,
  );

  useEffect(() => {
    if (serverUrl === undefined) return;
    const controller = new AbortController();
    void fetchAiStatus(controller.signal).then((answer) => {
      if (!controller.signal.aborted) setStatus(answer);
    });
    return () => controller.abort();
  }, [serverUrl]);

  return status;
}

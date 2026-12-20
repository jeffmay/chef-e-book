import type { ServerUrl } from "@recipe-book/shared";
import type { LinkedServer } from "../../hooks/useLinkedServers.ts";

/** A linked server, with a session there unless it says otherwise. */
export const linkedServer = (
  server: ServerUrl,
  state: "idle" | "logged_out" = "idle",
): LinkedServer => ({
  server,
  status: { state },
  device_requests: [],
});

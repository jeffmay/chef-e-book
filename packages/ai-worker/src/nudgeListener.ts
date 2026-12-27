import { createServer } from "node:http";
import {
  type HeartbeatRequest,
  NUDGE_HEADER,
  nudgeKey,
  verifyNudge,
  WAKE_HEADER,
} from "@recipe-book/shared";

export type NudgeHandlerOptions = {
  /** The worker's secret, which the server's nudges are signed with the hash of. */
  secret: string;
  /** What to do when nudged, answering what a heartbeat would say. */
  onNudge: () => Promise<HeartbeatRequest>;
  now?: () => number;
};

/**
 * Answers the server's nudge (`shared/src/ai/aiNudge.ts`). The address is public, so anything that
 * is not a `POST` the server signed a moment ago gets 401 and does nothing.
 */
export function createNudgeHandler(
  options: NudgeHandlerOptions,
): (request: Request) => Promise<Response> {
  const key = nudgeKey(options.secret);
  const now = options.now ?? Date.now;
  return async (request) => {
    const header = request.headers.get(NUDGE_HEADER) ?? "";
    if (request.method !== "POST" || !verifyNudge(header, key, now())) {
      return new Response(null, { status: 401 });
    }
    return Response.json(await options.onNudge());
  };
}

export type NudgeListener = { port: number; close(): Promise<void> };

/**
 * Serves `handler` on `host`:`port` (0 picks a free one). A nudge has no body, so none is read.
 * It listens on this machine by default: something in front, such as Tailscale Funnel, gives it the
 * public `https://` address the console holds.
 */
export async function listenForNudges(
  handler: (request: Request) => Promise<Response>,
  options: { port: number; host: string },
): Promise<NudgeListener> {
  const server = createServer((incoming, outgoing) => {
    incoming.resume();
    const respond = async () => {
      const headers = new Headers();
      // The only headers a handler reads: a nudge, and whether it may wake (see `wakeRelay.ts`)
      for (const name of [NUDGE_HEADER, WAKE_HEADER]) {
        const signature = incoming.headers[name];
        if (typeof signature === "string") headers.set(name, signature);
      }
      const method = incoming.method ?? "GET";
      const response = await handler(new Request("http://worker/", { method, headers }));
      outgoing.writeHead(response.status, Object.fromEntries(response.headers));
      outgoing.end(await response.text());
    };
    respond().catch(() => outgoing.writeHead(500).end());
  });
  // Anyone can reach it, so nobody may hold a connection open for long
  server.headersTimeout = 5000;
  server.requestTimeout = 10_000;
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(options.port, options.host, resolve);
  });
  const address = server.address();
  return {
    port: typeof address === "object" && address !== null ? address.port : options.port,
    close: () =>
      new Promise((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      }),
  };
}

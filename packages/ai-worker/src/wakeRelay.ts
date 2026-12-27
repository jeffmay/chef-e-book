import {
  type AsleepNudgeResponse,
  NUDGE_HEADER,
  verifyNudge,
  verifyWake,
  WAKE_HEADER,
} from "@recipe-book/shared";

/**
 * How long the sleeping machine gets to answer a nudge. An awake one takes well under a second, and
 * this plus a wake must fit in the server's `NUDGE_TIMEOUT_MS` (4 s).
 */
export const FORWARD_TIMEOUT_MS = 2000;

/** How long after sending a wake it is not sent again: polls nudge every few seconds. */
export const REWAKE_MS = 30_000;

export type WakeRelayOptions = {
  /** The signing key of the worker's nudges (`nudgeKey` of its secret). */
  key: Uint8Array;
  /** The nudge address of the worker itself, on the machine that sleeps. */
  targetUrl: string;
  /** Wakes that machine. */
  wake: () => Promise<void>;
  fetch?: typeof fetch | undefined;
  forwardTimeoutMs?: number;
  now?: () => number;
  log?: (message: string, detail?: unknown) => void;
};

/**
 * Stands at a worker's public nudge address on a machine that is always on, and wakes the machine
 * the worker runs on. A signed nudge is passed on; if the worker answers, so does this. If nothing
 * answers, the machine is taken to be asleep: it is woken when the server asked for that
 * (`WAKE_HEADER`), and either way the answer is an `AsleepNudgeResponse`. A machine that answers
 * with an error is awake, so its answer is passed on and nothing is woken. Unsigned requests get
 * 401: the address is public, and nobody else may wake the machine.
 */
export function createWakeRelayHandler(
  options: WakeRelayOptions,
): (request: Request) => Promise<Response> {
  const send = options.fetch ?? globalThis.fetch;
  const now = options.now ?? Date.now;
  const log = options.log ?? (() => {});
  const timeoutMs = options.forwardTimeoutMs ?? FORWARD_TIMEOUT_MS;
  let wokenAt: number | undefined;

  return async (request) => {
    const nudge = request.headers.get(NUDGE_HEADER) ?? "";
    if (request.method !== "POST" || !verifyNudge(nudge, options.key, now())) {
      return new Response(null, { status: 401 });
    }
    try {
      const response = await send(options.targetUrl, {
        method: "POST",
        headers: { [NUDGE_HEADER]: nudge },
        redirect: "error",
        signal: AbortSignal.timeout(timeoutMs),
      });
      const type = response.headers.get("content-type");
      return new Response(await response.text(), {
        status: response.status,
        ...(type !== null && { headers: { "content-type": type } }),
      });
    } catch {
      const waking = verifyWake(request.headers.get(WAKE_HEADER) ?? "", options.key, now());
      if (waking && (wokenAt === undefined || now() - wokenAt >= REWAKE_MS)) {
        try {
          await options.wake();
          wokenAt = now();
          log("Sent a wake");
        } catch (error) {
          log("Could not wake the machine:", error);
          return new Response(null, { status: 502 });
        }
      }
      const answer: AsleepNudgeResponse = { asleep: true, waking };
      return Response.json(answer);
    }
  };
}

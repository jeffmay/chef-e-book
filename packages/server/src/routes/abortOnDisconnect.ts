import type { Response } from "express";

/** Aborts when the client goes away before it has been answered, so the work for it can stop. */
export function abortOnDisconnect(res: Response): AbortSignal {
  const controller = new AbortController();
  res.on("close", () => {
    if (!res.writableEnded) controller.abort();
  });
  return controller.signal;
}

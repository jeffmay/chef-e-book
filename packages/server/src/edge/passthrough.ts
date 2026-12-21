import type { Context } from "hono";

/**
 * Set on a response by the edge app for a request it does not serve, so the wrapper hands the
 * request on to the next handler (the Node API function) instead of answering.
 */
export const PASSTHROUGH_HEADER = "x-chefe-passthrough";

/** The answer for a request the edge does not serve: an empty 404 marked for passing on. */
export function passthrough(c: Context): Response {
  return c.body(null, 404, { [PASSTHROUGH_HEADER]: "1" });
}

export function isPassthrough(response: Response): boolean {
  return response.headers.get(PASSTHROUGH_HEADER) !== null;
}

/**
 * Answers a request with the edge app, or, when the app does not serve it, with whatever comes
 * next (`context.next()`: the Node function, the static site). The request body is untouched in
 * that case, because the app decides before reading it.
 */
export async function handleEdge(
  app: { fetch(request: Request): Response | Promise<Response> },
  request: Request,
  context: { next(): Promise<Response> },
): Promise<Response> {
  const response = await app.fetch(request);
  return isPassthrough(response) ? context.next() : response;
}

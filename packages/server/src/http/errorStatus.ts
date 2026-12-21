/** The error statuses the server answers with (what Hono's `c.json` accepts as a literal). */
const ERROR_STATUSES = [400, 401, 403, 404, 409, 422, 429, 500, 502, 503, 504] as const;

export type ErrorStatus = (typeof ERROR_STATUSES)[number];

/** A status a service returned as a plain number, as one `c.json` takes; anything else is a 500. */
export function errorStatus(status: number): ErrorStatus {
  return ERROR_STATUSES.find((known) => known === status) ?? 500;
}

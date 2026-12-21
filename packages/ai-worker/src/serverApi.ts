import {
  type AnswerRequest,
  AnswerResponse,
  ClaimedRequest,
  type HeartbeatRequest,
  HeartbeatResponse,
  ReleaseResponse,
} from "@recipe-book/shared";
import { type } from "arktype";

/**
 * Why a call to the server failed. `unauthorized` means the secret is wrong, rotated away or its
 * worker disabled, which retrying will not fix; `unavailable` is anything else worth trying again.
 */
export class WorkerApiError extends Error {
  readonly kind: "unauthorized" | "unavailable";

  constructor(kind: "unauthorized" | "unavailable", message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "WorkerApiError";
    this.kind = kind;
  }
}

/** What the worker asks of the server. */
export interface WorkerServerApi {
  /** Waits up to `waitMs` for a request; `undefined` when there is none. */
  claim(waitMs: number, signal?: AbortSignal): Promise<ClaimedRequest | undefined>;
  heartbeat(request: HeartbeatRequest, signal?: AbortSignal): Promise<HeartbeatResponse>;
  /** Whether the answer was taken (another worker's may have got there first). */
  answer(id: string, answer: AnswerRequest, signal?: AbortSignal): Promise<boolean>;
  release(id: string, signal?: AbortSignal): Promise<boolean>;
}

/** Long enough for a claim's wait, and for the server's own slack. */
const REQUEST_SLACK_MS = 15_000;

export function createWorkerServerApi(options: {
  /** The server's address, such as `https://sync.example.com`. */
  url: string;
  secret: string;
  fetch?: typeof fetch;
}): WorkerServerApi {
  const base = options.url.replace(/\/+$/, "");
  const send = options.fetch ?? globalThis.fetch;

  async function post(
    path: string,
    body: object,
    timeoutMs: number,
    signal?: AbortSignal,
  ): Promise<Response> {
    const deadline = AbortSignal.timeout(timeoutMs);
    let response: Response;
    try {
      response = await send(`${base}/ai/worker${path}`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${options.secret}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(body),
        signal: signal === undefined ? deadline : AbortSignal.any([signal, deadline]),
      });
    } catch (error) {
      // The worker is shutting down: hand that back as it is
      signal?.throwIfAborted();
      throw new WorkerApiError("unavailable", `The server could not be reached: ${String(error)}`, {
        cause: error,
      });
    }
    if (response.status === 401) {
      throw new WorkerApiError("unauthorized", "The server refused this worker's secret.");
    }
    return response;
  }

  /** The JSON body of a successful answer, checked against `schema`. */
  async function read<T>(
    response: Response,
    check: (body: unknown) => T | type.errors,
  ): Promise<T> {
    if (!response.ok) {
      throw new WorkerApiError("unavailable", `The server answered ${response.status}.`);
    }
    const parsed = check(await response.json().catch(() => undefined));
    if (parsed instanceof type.errors) {
      throw new WorkerApiError(
        "unavailable",
        `The server sent something unexpected: ${parsed.summary}`,
      );
    }
    return parsed;
  }

  return {
    async claim(waitMs, signal) {
      const response = await post("/claim", { wait_ms: waitMs }, waitMs + REQUEST_SLACK_MS, signal);
      if (response.status === 204) return undefined;
      return read(response, (body) => ClaimedRequest.type(body));
    },
    async heartbeat(request, signal) {
      const response = await post("/heartbeat", request, REQUEST_SLACK_MS, signal);
      return read(response, (body) => HeartbeatResponse.type(body));
    },
    async answer(id, answer, signal) {
      const response = await post(
        `/requests/${encodeURIComponent(id)}/answer`,
        answer,
        REQUEST_SLACK_MS,
        signal,
      );
      return (await read(response, (body) => AnswerResponse.type(body))).accepted;
    },
    async release(id, signal) {
      const response = await post(
        `/requests/${encodeURIComponent(id)}/release`,
        {},
        REQUEST_SLACK_MS,
        signal,
      );
      return (await read(response, (body) => ReleaseResponse.type(body))).released;
    },
  };
}

import type {
  AiFailureReason,
  AiRequestStateListener,
  AiStatusResponse,
  ApiResult,
  InterpretInstructionsRequest,
  InterpretInstructionsResponse,
  OrganizeIngredientsRequest,
  OrganizeIngredientsResponse,
  ServerUrl,
  ServerUserResponse,
  StartAiJobRequest,
  StartAiJobResponse,
  UserServerApi,
} from "@recipe-book/shared";
import type { ReadonlyDeep } from "type-fest";

/** Why a server AI call failed: the server's reason, or that its session here has ended. */
export type ServerAiFailure = AiFailureReason | "logged_out";

export type ServerResult<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly reason: ServerAiFailure; readonly message: string };

/** Server AI on one linked server, acting for the user. Its calls never reject. */
export type ServerAi = {
  readonly server: ServerUrl;
  /** Whether the server can run AI now, and whether it runs jobs and needs a license. */
  status(signal?: AbortSignal): Promise<AiStatusResponse>;
  /** The user's server user there, with its running licenses. */
  serverUser(): Promise<ServerResult<ServerUserResponse>>;
  startJob(
    request: ReadonlyDeep<StartAiJobRequest>,
    signal?: AbortSignal,
  ): Promise<ServerResult<StartAiJobResponse>>;
  /** Tells the server the app is done with a job; a failure is only logged. */
  finishJob(jobId: string, failed: boolean): Promise<void>;
  /** `onState` hears whether a request the server queued for a worker is waiting or running. */
  organizeIngredients(
    request: ReadonlyDeep<OrganizeIngredientsRequest>,
    signal?: AbortSignal,
    onState?: AiRequestStateListener,
  ): Promise<ServerResult<OrganizeIngredientsResponse>>;
  interpretInstructions(
    request: ReadonlyDeep<InterpretInstructionsRequest>,
    signal?: AbortSignal,
    onState?: AiRequestStateListener,
  ): Promise<ServerResult<InterpretInstructionsResponse>>;
};

/**
 * A server's answer as a `ServerResult`: the server's own reason when it gives one, `logged_out`
 * for 401, `invalid_output` for an answer this app cannot read, and `unavailable` otherwise.
 */
export function toServerResult<T>(server: ServerUrl, result: ApiResult<T>): ServerResult<T> {
  if (result.ok) return { ok: true, value: result.value };
  if (result.reason !== undefined) {
    return { ok: false, reason: result.reason, message: result.error };
  }
  if (result.status === 401) {
    return {
      ok: false,
      reason: "logged_out",
      message: `Log in to ${server} again from the Servers menu to use its AI.`,
    };
  }
  // A 2xx the app could not read: the answer, not the server, is at fault
  const reason = result.status >= 200 && result.status < 300 ? "invalid_output" : "unavailable";
  return { ok: false, reason, message: result.error };
}

/** Server AI through a linked server's API (its session cookies, one refresh on 401). */
export function serverAi(api: UserServerApi): ServerAi {
  const { server } = api;
  return {
    server,
    async status(signal) {
      const result = await api.aiStatus(signal);
      return result.ok ? result.value : { available: false, engine: "none", reason: result.error };
    },
    serverUser: async () => toServerResult(server, await api.serverUser()),
    startJob: async (request, signal) =>
      toServerResult(server, await api.startAiJob(request, signal)),
    async finishJob(jobId, failed) {
      const result = await api.finishAiJob(jobId, failed ? { failed: true } : {});
      if (!result.ok) console.warn(`Could not finish AI job ${jobId} on ${server}:`, result.error);
    },
    organizeIngredients: async (request, signal, onState) =>
      toServerResult(server, await api.organizeIngredients(request, signal, onState)),
    interpretInstructions: async (request, signal, onState) =>
      toServerResult(server, await api.interpretInstructions(request, signal, onState)),
  };
}

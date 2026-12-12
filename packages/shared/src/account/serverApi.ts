import { type } from "arktype";
import type { ReadonlyDeep } from "type-fest";
import { Passkey, type ServerUrl } from "../types/account.ts";
import { Companion, type AnyCompanion } from "../types/companion.ts";
import { UserId } from "../types/recipeBook.ts";
import { DeviceRequest } from "./deviceRequest.ts";

/**
 * One HTTP exchange with a sync server, as JSON. The web app sends it with `fetch` (credentials
 * included, so the server's HttpOnly cookies travel); tests send it to the server app directly.
 * It throws only when the server cannot be reached.
 */
export type ServerTransport = (
  request: Readonly<{
    method: "GET" | "POST" | "PUT" | "DELETE";
    path: string;
    body?: unknown;
    headers?: Readonly<Record<string, string>>;
  }>,
) => Promise<{ status: number; body: unknown }>;

/**
 * The user a request is made for. Everyone using a browser shares its cookies, so a session cookie
 * may belong to another user of the device; the server answers 401 when it does, rather than act
 * as that user.
 */
export const SESSION_USER_HEADER = "X-Chefe-User";

/** A server's answer: the checked value, or the status and the server's reason (status 0: unreachable). */
export type ApiResult<T> = { ok: true; value: T } | { ok: false; status: number; error: string };

const ErrorBody = type({ error: "string" });
const Base64 = type("string.base64");
/** WebAuthn options as the server sends them; the authenticator library checks them itself. */
const Options = type("Record<string, unknown>");

export const RegisterOptionsResponse = Companion(
  "RegisterOptionsResponse",
  type({ registration_id: "string > 0", options: Options }),
);
export const RegisterVerifyResponse = Companion(
  "RegisterVerifyResponse",
  type({ passkey: Passkey.type }),
);
export const RegisterCompleteResponse = Companion(
  "RegisterCompleteResponse",
  type({ code: "string > 0", user_doc: Base64 }),
);
export const LoginOptionsResponse = Companion(
  "LoginOptionsResponse",
  type({ login_id: "string > 0", options: Options }),
);
export const CodeResponse = Companion("CodeResponse", type({ code: "string > 0" }));
export const MeResponse = Companion(
  "MeResponse",
  type({ user_id: UserId.type, name: "string", username: "string | null" }),
);
export const UserSyncResponse = Companion("UserSyncResponse", type({ update: Base64 }));
export const DeviceRequestsResponse = Companion(
  "DeviceRequestsResponse",
  type({ requests: DeviceRequest.type.array() }),
);
const Anything = Companion("Anything", type("unknown"));

export type PkceChallenge = { code_challenge: string; code_challenge_method: "S256" };

/** The user-facing endpoints of a sync server: joining, logging in, and the user's own document. */
export type UserServerApi = {
  readonly server: ServerUrl;
  registerOptions(
    body: ReadonlyDeep<{ user_id: UserId; user_doc: string } & PkceChallenge>,
  ): Promise<ApiResult<typeof RegisterOptionsResponse.type.infer>>;
  registerVerify(
    body: ReadonlyDeep<{ registration_id: string; response: unknown; passkey_name?: string }>,
  ): Promise<ApiResult<typeof RegisterVerifyResponse.type.infer>>;
  registerComplete(
    body: ReadonlyDeep<{ registration_id: string; user_doc_update: string }>,
  ): Promise<ApiResult<typeof RegisterCompleteResponse.type.infer>>;
  loginOptions(
    body: ReadonlyDeep<{ username?: string }>,
  ): Promise<ApiResult<typeof LoginOptionsResponse.type.infer>>;
  loginVerify(
    body: ReadonlyDeep<{ login_id: string; response: unknown } & PkceChallenge>,
  ): Promise<ApiResult<typeof CodeResponse.type.infer>>;
  /** Exchanges a code for tokens, which the server sets as HttpOnly cookies. */
  exchangeCode(code: string, codeVerifier: string): Promise<ApiResult<null>>;
  logout(): Promise<ApiResult<null>>;
  me(): Promise<ApiResult<typeof MeResponse.type.infer>>;
  /** Sends the client's update (if any) and returns the server's whole copy. */
  syncUser(update?: string): Promise<ApiResult<typeof UserSyncResponse.type.infer>>;
  requestDevice(request: ReadonlyDeep<DeviceRequest>): Promise<ApiResult<null>>;
  deviceRequests(): Promise<ApiResult<typeof DeviceRequestsResponse.type.infer>>;
  deleteDeviceRequest(deviceId: string): Promise<ApiResult<null>>;
};

/**
 * The user endpoints of `server` over `transport`. Every answer is checked against its schema.
 * A call that needs a session and gets 401 asks `/oauth/token` for a fresh one with the refresh
 * cookie, once, and tries again, so an expired access token never reaches the caller.
 */
export function createUserServerApi(options: {
  server: ServerUrl;
  clientId: string;
  transport: ServerTransport;
  /** The user this device is acting for; sent with every request (see `SESSION_USER_HEADER`). */
  userId?: UserId;
}): UserServerApi {
  const { server, clientId, transport, userId } = options;
  const headers = userId === undefined ? undefined : { [SESSION_USER_HEADER]: userId };

  async function send<C extends AnyCompanion>(
    response: C,
    method: "GET" | "POST" | "PUT" | "DELETE",
    path: string,
    body?: unknown,
  ): Promise<ApiResult<C["type"]["infer"]>> {
    let reply: { status: number; body: unknown };
    try {
      reply = await transport({
        method,
        path,
        ...(body !== undefined && { body }),
        ...(headers !== undefined && { headers }),
      });
    } catch (e) {
      return {
        ok: false,
        status: 0,
        error: `${server} could not be reached${e instanceof Error ? `: ${e.message}` : "."}`,
      };
    }
    if (reply.status < 200 || reply.status >= 300) {
      const error = ErrorBody(reply.body);
      return {
        ok: false,
        status: reply.status,
        error: error instanceof type.errors ? `${server} answered ${reply.status}.` : error.error,
      };
    }
    const value = response.type(reply.body);
    if (value instanceof type.errors) {
      return {
        ok: false,
        status: reply.status,
        error: `${server} sent an answer this app does not understand: ${value.summary}`,
      };
    }
    return { ok: true, value };
  }

  async function refresh(): Promise<boolean> {
    const result = await send(Anything, "POST", "/oauth/token", {
      grant_type: "refresh_token",
      client_id: clientId,
      delivery: "cookie",
    });
    return result.ok;
  }

  /** A call that needs a session: on 401, refresh once and try again. */
  async function authed<C extends AnyCompanion>(
    response: C,
    method: "GET" | "POST" | "PUT" | "DELETE",
    path: string,
    body?: unknown,
  ): Promise<ApiResult<C["type"]["infer"]>> {
    const first = await send(response, method, path, body);
    if (first.ok || first.status !== 401) return first;
    return (await refresh()) ? send(response, method, path, body) : first;
  }

  const none = <T>(result: ApiResult<T>): ApiResult<null> =>
    result.ok ? { ok: true, value: null } : result;

  return {
    server,
    registerOptions: (body) =>
      // Optional session: an existing user must be logged in to add a passkey.
      send(RegisterOptionsResponse, "POST", "/auth/register/options", {
        ...body,
        client_id: clientId,
      }),
    registerVerify: (body) => send(RegisterVerifyResponse, "POST", "/auth/register/verify", body),
    registerComplete: (body) =>
      send(RegisterCompleteResponse, "POST", "/auth/register/complete", body),
    loginOptions: (body) => send(LoginOptionsResponse, "POST", "/auth/login/options", body),
    loginVerify: (body) =>
      send(CodeResponse, "POST", "/auth/login/verify", { ...body, client_id: clientId }),
    exchangeCode: async (code, codeVerifier) =>
      none(
        await send(Anything, "POST", "/oauth/token", {
          grant_type: "authorization_code",
          code,
          code_verifier: codeVerifier,
          client_id: clientId,
          delivery: "cookie",
        }),
      ),
    logout: async () => none(await send(Anything, "POST", "/oauth/logout", {})),
    me: () => authed(MeResponse, "GET", "/users/me"),
    syncUser: (update) =>
      authed(UserSyncResponse, "POST", "/users/sync", update === undefined ? {} : { update }),
    requestDevice: async (request) =>
      none(await authed(Anything, "POST", "/users/device-requests", { request })),
    deviceRequests: () => authed(DeviceRequestsResponse, "GET", "/users/device-requests"),
    deleteDeviceRequest: async (deviceId) =>
      none(
        await authed(Anything, "DELETE", `/users/device-requests/${encodeURIComponent(deviceId)}`),
      ),
  };
}

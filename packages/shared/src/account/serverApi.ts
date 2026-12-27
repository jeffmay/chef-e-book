import { type } from "arktype";
import type { ReadonlyDeep } from "type-fest";
import { Passkey, type ServerUrl } from "../types/account.ts";
import { Companion, type AnyCompanion } from "../types/companion.ts";
import type { AddContactRequest, NewLicenseRequest } from "../licenses/licenseWire.ts";
import {
  ContactResponse,
  ContactsResponse,
  LicenseKindsResponse,
  LicenseRequestResponse,
  LicenseRequestsResponse,
} from "../licenses/licenseWire.ts";
import { LinkCodeResponse, ServerUserResponse } from "./serverUser.ts";
import { AccessRequest, BookMember, BookRole, type AccessRequestId } from "../types/bookAccess.ts";
import { UserId, type RecipeBookId } from "../types/recipeBook.ts";
import { DeviceRequest } from "./deviceRequest.ts";
import { AiFailureReason, AiStatusResponse } from "../ai/aiStatus.ts";
import { AiRequestStatus, EnqueuedAiRequest } from "../ai/aiRequests.ts";
import {
  type FinishAiJobRequest,
  type StartAiJobRequest,
  StartAiJobResponse,
} from "../ai/aiJobs.ts";
import {
  type InterpretInstructionsRequest,
  InterpretInstructionsResponse,
} from "../ai/instructions/interpretWire.ts";
import {
  type OrganizeIngredientsRequest,
  OrganizeIngredientsResponse,
} from "../ai/organize/organizeWire.ts";
import { type ExtractRecipeRequest, ExtractRecipeResponse } from "../ingest/web/webRecipe.ts";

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
    /** Gives up on the request (a transport that cannot just ignores it). */
    signal?: AbortSignal;
  }>,
) => Promise<{ status: number; body: unknown }>;

/**
 * The user a request is made for. Everyone using a browser shares its cookies, so a session cookie
 * may belong to another user of the device; the server answers 401 when it does, rather than act
 * as that user.
 */
export const SESSION_USER_HEADER = "X-Chefe-User";

/**
 * A refusal the app acts on rather than only shows. `user_exists`: the server already stores this
 * user, so joining it again takes a login with the passkey made for it.
 */
export const ApiErrorCode = Companion("ApiErrorCode", type("'user_exists'"));
export type ApiErrorCode = typeof ApiErrorCode.type.infer;

/**
 * A server's answer: the checked value, or the status and the server's words (status 0:
 * unreachable). A failed AI request also says why, as `reason`, and some refusals carry a `code`.
 */
export type ApiResult<T> =
  | { ok: true; value: T }
  | { ok: false; status: number; error: string; reason?: AiFailureReason; code?: ApiErrorCode };

const ErrorBody = type({ error: "string", "reason?": "string", "code?": "string" });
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
export const BookSyncResponse = Companion(
  "BookSyncResponse",
  type({ update: Base64, role: BookRole.type }),
);
export const ServerBooksResponse = Companion(
  "ServerBooksResponse",
  type({
    books: type({ book_id: "string > 0", role: BookRole.type, name: "string | null" }).array(),
  }),
);
/** A book user as a server describes them beside a book. */
const BookUserOnServer = type({
  user_id: UserId.type,
  name: "string | null",
  username: "string | null",
});
export const BookOwnersResponse = Companion(
  "BookOwnersResponse",
  type({ owners: BookUserOnServer.array() }),
);
export const BookAccessResponse = Companion(
  "BookAccessResponse",
  type({
    /** `licensed`: the member has Server AI on this server (a server with licenses says so). */
    members: BookUserOnServer.and(BookMember.type).and({ "licensed?": "boolean" }).array(),
    requests: AccessRequest.type.array(),
  }),
);
export type BookAccessResponse = typeof BookAccessResponse.type.infer;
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
  /**
   * Sends the book (or nothing, to only fetch it) and returns the server's whole copy and the
   * user's role. The first user to send a book to a server becomes its owner there.
   */
  syncBook(
    bookId: RecipeBookId,
    update?: string,
  ): Promise<ApiResult<typeof BookSyncResponse.type.infer>>;
  /** The books the user has a role on here. */
  listBooks(): Promise<ApiResult<typeof ServerBooksResponse.type.infer>>;
  /** Who to ask for a role on a book (any logged-in user may ask). */
  bookOwners(bookId: RecipeBookId): Promise<ApiResult<typeof BookOwnersResponse.type.infer>>;
  /** Members (with names) and waiting requests, for members. */
  bookAccess(bookId: RecipeBookId): Promise<ApiResult<BookAccessResponse>>;
  /** Asks for a role; the answer is the request (one per user: it replaces an earlier one). */
  requestRole(bookId: RecipeBookId, role: BookRole): Promise<ApiResult<AccessRequest>>;
  /** An owner approves a request, with the role asked for unless another is given. */
  approveRequest(
    bookId: RecipeBookId,
    requestId: AccessRequestId,
    role?: BookRole,
  ): Promise<ApiResult<null>>;
  /** An owner declines a request, or the requester withdraws it. */
  declineRequest(bookId: RecipeBookId, requestId: AccessRequestId): Promise<ApiResult<null>>;
  /** The server user this book user is linked to here, with the licenses running for it. */
  serverUser(): Promise<ApiResult<ServerUserResponse>>;
  /** A one-time code another book user enters to link to the same server user. */
  makeLinkCode(): Promise<ApiResult<LinkCodeResponse>>;
  link(code: string): Promise<ApiResult<ServerUserResponse>>;
  unlink(): Promise<ApiResult<null>>;
  /** The license kinds that may be asked for. */
  licenseKinds(): Promise<ApiResult<LicenseKindsResponse>>;
  contacts(): Promise<ApiResult<ContactsResponse>>;
  /**
   * Adds an email address or phone number and sends it a code. A book user with no server user
   * here gets one, named after their username.
   */
  addContact(contact: ReadonlyDeep<AddContactRequest>): Promise<ApiResult<ContactResponse>>;
  verifyContact(contactId: string, code: string): Promise<ApiResult<ContactResponse>>;
  deleteContact(contactId: string): Promise<ApiResult<null>>;
  /** Asks for a license, with a verified contact. An earlier pending request is withdrawn. */
  requestLicense(
    request: ReadonlyDeep<NewLicenseRequest>,
  ): Promise<ApiResult<LicenseRequestResponse>>;
  licenseRequests(): Promise<ApiResult<LicenseRequestsResponse>>;
  withdrawLicenseRequest(requestId: string): Promise<ApiResult<null>>;
  /** Whether the server can run AI requests now, and how (no session needed). */
  aiStatus(signal?: AbortSignal): Promise<ApiResult<AiStatusResponse>>;
  /** Starts an AI job for a book, under a license when the server needs one. */
  startAiJob(
    request: ReadonlyDeep<StartAiJobRequest>,
    signal?: AbortSignal,
  ): Promise<ApiResult<StartAiJobResponse>>;
  /** Tells the server the app is done with a job. */
  finishAiJob(jobId: string, request?: ReadonlyDeep<FinishAiJobRequest>): Promise<ApiResult<null>>;
  /**
   * One step: suggestions for up to `ORGANIZE_BATCH_SIZE` ingredients. A server that queues AI for
   * workers (`AI_ENGINE=workers`) answers 202; the call then polls `GET /ai/requests/:id` until it
   * is done or failed, calling `onState` when the request is `queued` and when it is `running`,
   * and with the worker's name while a queued one waits for its machine to wake.
   */
  organizeIngredients(
    request: ReadonlyDeep<OrganizeIngredientsRequest>,
    signal?: AbortSignal,
    onState?: AiRequestStateListener,
  ): Promise<ApiResult<OrganizeIngredientsResponse>>;
  /** One step: some of one recipe's text, as steps. Waits for a queued request as above. */
  interpretInstructions(
    request: ReadonlyDeep<InterpretInstructionsRequest>,
    signal?: AbortSignal,
    onState?: AiRequestStateListener,
  ): Promise<ApiResult<InterpretInstructionsResponse>>;
  /** Reads the recipe on a web page (422: there is none; 404: the server is too old to). */
  extractRecipe(
    request: ReadonlyDeep<ExtractRecipeRequest>,
    signal?: AbortSignal,
  ): Promise<ApiResult<ExtractRecipeResponse>>;
};

/** Told where a queued AI request is, each time it changes. */
export type AiRequestStateListener = (state: "queued" | "running", waking?: string) => void;

/** How long to wait between asks about a queued AI request. */
export const AI_POLL_MS = 1000;

/** How many answers in a row that could not be had end the wait for a queued AI request. */
const AI_POLL_TRIES = 3;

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
  /** How long to wait between asks about a queued AI request (`AI_POLL_MS`). */
  aiPollMs?: number;
}): UserServerApi {
  const { server, clientId, transport, userId } = options;
  const aiPollMs = options.aiPollMs ?? AI_POLL_MS;
  const headers = userId === undefined ? undefined : { [SESSION_USER_HEADER]: userId };

  async function send<C extends AnyCompanion>(
    response: C,
    method: "GET" | "POST" | "PUT" | "DELETE",
    path: string,
    body?: unknown,
    signal?: AbortSignal,
  ): Promise<ApiResult<C["type"]["infer"]>> {
    let reply: { status: number; body: unknown };
    try {
      reply = await transport({
        method,
        path,
        ...(body !== undefined && { body }),
        ...(headers !== undefined && { headers }),
        ...(signal !== undefined && { signal }),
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
      if (error instanceof type.errors) {
        return { ok: false, status: reply.status, error: `${server} answered ${reply.status}.` };
      }
      const reason = AiFailureReason.type(error.reason);
      const code = ApiErrorCode.type(error.code);
      return {
        ok: false,
        status: reply.status,
        error: error.error,
        ...(!(reason instanceof type.errors) && { reason }),
        ...(!(code instanceof type.errors) && { code }),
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
    signal?: AbortSignal,
  ): Promise<ApiResult<C["type"]["infer"]>> {
    const first = await send(response, method, path, body, signal);
    if (first.ok || first.status !== 401 || signal?.aborted === true) return first;
    return (await refresh()) ? send(response, method, path, body, signal) : first;
  }

  /**
   * An AI step: the server's answer, or, when it queued the request for a worker (202 with a
   * request id), what the worker made of it, found by asking `GET /ai/requests/:id` until it is
   * done or has failed. A failed request answers with its reason, as the synchronous call does.
   */
  async function aiStep<C extends AnyCompanion>(
    response: C,
    path: string,
    request: unknown,
    signal: AbortSignal | undefined,
    onState: AiRequestStateListener | undefined,
  ): Promise<ApiResult<C["type"]["infer"]>> {
    const submitted = await authed(Anything, "POST", path, request, signal);
    if (!submitted.ok) return submitted;
    const queued = EnqueuedAiRequest.type(submitted.value);
    const answer = (value: unknown): ApiResult<C["type"]["infer"]> => {
      const checked = response.type(value);
      return checked instanceof type.errors
        ? {
            ok: false,
            status: 200,
            error: `${server} sent an answer this app does not understand: ${checked.summary}`,
          }
        : { ok: true, value: checked };
    };
    if (queued instanceof type.errors) return answer(submitted.value);

    onState?.("queued");
    let seen: "queued" | "running" = "queued";
    let seenWaking: string | undefined;
    let misses = 0;
    for (;;) {
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, aiPollMs);
        signal?.addEventListener(
          "abort",
          () => {
            clearTimeout(timer);
            resolve();
          },
          { once: true },
        );
      });
      if (signal?.aborted === true) {
        return { ok: false, status: 0, error: `The wait for ${server}'s AI was stopped.` };
      }
      const polled = await authed(
        AiRequestStatus,
        "GET",
        `/ai/requests/${encodeURIComponent(queued.request_id)}`,
        undefined,
        signal,
      );
      if (!polled.ok) {
        // A dropped connection is tried again; anything the server said, or too many, ends the wait
        if (polled.status === 0 && ++misses < AI_POLL_TRIES) continue;
        return polled;
      }
      misses = 0;
      const status = polled.value;
      if (status.state === "done") {
        return status.answer === undefined
          ? { ok: false, status: 200, error: `${server} sent no answer for the AI request.` }
          : answer(status.answer);
      }
      if (status.state === "failed") {
        return {
          ok: false,
          status: 503,
          error: status.error ?? `${server} could not answer the AI request.`,
          ...(status.reason !== undefined && { reason: status.reason }),
        };
      }
      if (status.state !== seen || status.waking !== seenWaking) {
        seen = status.state;
        seenWaking = status.waking;
        if (status.waking === undefined) onState?.(status.state);
        else onState?.(status.state, status.waking);
      }
    }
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
    syncBook: (bookId, update) =>
      authed(BookSyncResponse, "POST", "/sync", {
        book_id: bookId,
        ...(update !== undefined && { update }),
      }),
    listBooks: () => authed(ServerBooksResponse, "GET", "/books"),
    bookOwners: (bookId) => authed(BookOwnersResponse, "GET", `/books/${bookId}/owners`),
    bookAccess: (bookId) => authed(BookAccessResponse, "GET", `/books/${bookId}/access`),
    requestRole: (bookId, role) =>
      authed(AccessRequest, "POST", `/books/${bookId}/requests`, { role }),
    approveRequest: async (bookId, requestId, role) =>
      none(
        await authed(
          Anything,
          "POST",
          `/books/${bookId}/requests/${requestId}/approve`,
          role === undefined ? {} : { role },
        ),
      ),
    declineRequest: async (bookId, requestId) =>
      none(await authed(Anything, "DELETE", `/books/${bookId}/requests/${requestId}`)),
    deleteDeviceRequest: async (deviceId) =>
      none(
        await authed(Anything, "DELETE", `/users/device-requests/${encodeURIComponent(deviceId)}`),
      ),
    serverUser: () => authed(ServerUserResponse, "GET", "/server-user"),
    makeLinkCode: () => authed(LinkCodeResponse, "POST", "/server-user/link-codes", {}),
    link: (code) => authed(ServerUserResponse, "POST", "/server-user/link", { code }),
    unlink: async () => none(await authed(Anything, "DELETE", "/server-user/link")),
    licenseKinds: () => authed(LicenseKindsResponse, "GET", "/server-user/license-kinds"),
    contacts: () => authed(ContactsResponse, "GET", "/server-user/contacts"),
    addContact: (contact) => authed(ContactResponse, "POST", "/server-user/contacts", contact),
    verifyContact: (contactId, code) =>
      authed(
        ContactResponse,
        "POST",
        `/server-user/contacts/${encodeURIComponent(contactId)}/verify`,
        { code },
      ),
    deleteContact: async (contactId) =>
      none(
        await authed(Anything, "DELETE", `/server-user/contacts/${encodeURIComponent(contactId)}`),
      ),
    requestLicense: (request) =>
      authed(LicenseRequestResponse, "POST", "/server-user/license-requests", request),
    licenseRequests: () => authed(LicenseRequestsResponse, "GET", "/server-user/license-requests"),
    withdrawLicenseRequest: async (requestId) =>
      none(
        await authed(
          Anything,
          "DELETE",
          `/server-user/license-requests/${encodeURIComponent(requestId)}`,
        ),
      ),
    aiStatus: (signal) => send(AiStatusResponse, "GET", "/ai/status", undefined, signal),
    startAiJob: (request, signal) =>
      authed(StartAiJobResponse, "POST", "/ai/jobs", request, signal),
    finishAiJob: async (jobId, request = {}) =>
      none(await authed(Anything, "POST", `/ai/jobs/${encodeURIComponent(jobId)}/finish`, request)),
    // A step names its job, so its session matters: an expired one is refreshed like any other
    organizeIngredients: (request, signal, onState) =>
      aiStep(OrganizeIngredientsResponse, "/ai/organize-ingredients", request, signal, onState),
    interpretInstructions: (request, signal, onState) =>
      aiStep(InterpretInstructionsResponse, "/ai/interpret-instructions", request, signal, onState),
    extractRecipe: (request, signal) =>
      authed(ExtractRecipeResponse, "POST", "/recipes/extract", request, signal),
  };
}

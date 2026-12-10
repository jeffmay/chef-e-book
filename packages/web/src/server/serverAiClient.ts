import {
  AiErrorResponse,
  type AiFailureReason,
  AiStatusResponse,
  type AnyCompanion,
  type InterpretInstructionsRequest,
  InterpretInstructionsResponse,
  type OrganizeIngredientsRequest,
  OrganizeIngredientsResponse,
} from "@recipe-book/shared";
import { type } from "arktype";
import type { ReadonlyDeep } from "type-fest";
import { SERVER_URL } from "../config.ts";

export type ServerResult<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly reason: AiFailureReason; readonly message: string };

type FetchInit = NonNullable<Parameters<typeof fetch>[1]>;

const NO_SERVER = "No server is configured (VITE_SERVER_URL).";

function failed(reason: AiFailureReason, message: string): ServerResult<never> {
  return { ok: false, reason, message };
}

/** Calls the server and checks its answer. Never rejects: every failure is a result. */
async function call<C extends AnyCompanion>(
  response: C,
  path: string,
  init: FetchInit,
): Promise<ServerResult<C["type"]["infer"]>> {
  if (SERVER_URL === undefined) return failed("unavailable", NO_SERVER);
  try {
    const reply = await fetch(`${SERVER_URL}${path}`, init);
    const body: unknown = await reply.json();
    if (!reply.ok) {
      const error = AiErrorResponse.type(body);
      return error instanceof type.errors
        ? failed("unavailable", `The server answered ${reply.status}.`)
        : failed(error.reason ?? "unavailable", error.error);
    }
    const value = response.type(body);
    return value instanceof type.errors
      ? failed("invalid_output", "The server sent an answer this app does not understand.")
      : { ok: true, value };
  } catch {
    return failed("unavailable", "The server could not be reached.");
  }
}

/** Whether the server can run AI requests. */
export async function fetchAiStatus(signal?: AbortSignal): Promise<AiStatusResponse> {
  const result = await call(AiStatusResponse, "/ai/status", { ...(signal && { signal }) });
  return result.ok ? result.value : { available: false, engine: "none", reason: result.message };
}

export function organizeIngredients(
  request: ReadonlyDeep<OrganizeIngredientsRequest>,
  signal?: AbortSignal,
): Promise<ServerResult<OrganizeIngredientsResponse>> {
  return call(OrganizeIngredientsResponse, "/ai/organize-ingredients", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(request),
    ...(signal && { signal }),
  });
}

export function interpretInstructions(
  request: ReadonlyDeep<InterpretInstructionsRequest>,
  signal?: AbortSignal,
): Promise<ServerResult<InterpretInstructionsResponse>> {
  return call(InterpretInstructionsResponse, "/ai/interpret-instructions", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(request),
    ...(signal && { signal }),
  });
}

import { type } from "arktype";
import type { ReadonlyDeep } from "type-fest";
import { Base64Url } from "../crypto/base64.ts";
import { signWithDeviceKey, verifyDeviceSignature } from "../crypto/deviceKeys.ts";
import { DeviceKey, type UserAccount } from "../types/account.ts";
import { Companion } from "../types/companion.ts";
import { UserId } from "../types/recipeBook.ts";

/** The FIPS 204 context a device signs its request to join an account in. */
export const DEVICE_REQUEST_CONTEXT = "chefe-device-request-v1";
const DEVICE_REQUEST_FORMAT = "chefe_device_request";

/** What a new device signs when it asks to join an account: who, which key, and when. */
export const DeviceRequestPayload = Companion(
  "DeviceRequestPayload",
  type({
    format: type.unit(DEVICE_REQUEST_FORMAT),
    user_id: UserId.type,
    device: DeviceKey.type,
    requested_at: "number.epoch",
  }).onDeepUndeclaredKey("reject"),
);
export type DeviceRequestPayload = typeof DeviceRequestPayload.type.infer;

/**
 * A new device's request to join an account, signed with the key it asks to add, so it proves it
 * holds that key. `payload` is kept as the exact string that was signed. A device already on the
 * account approves it by signing `add_device` for `device`.
 */
export const DeviceRequest = Companion(
  "DeviceRequest",
  type({ payload: "string > 0", signature: Base64Url.type }).onUndeclaredKey("reject"),
);
export type DeviceRequest = typeof DeviceRequest.type.infer;

export function signDeviceRequest(
  input: ReadonlyDeep<{
    user_id: UserId;
    device: DeviceKey;
    secret_key: Uint8Array;
    requested_at?: number;
  }>,
): DeviceRequest {
  const payload: DeviceRequestPayload = {
    format: DEVICE_REQUEST_FORMAT,
    user_id: input.user_id,
    device: DeviceKey.type.assert(input.device),
    requested_at: input.requested_at ?? Date.now(),
  };
  const text = JSON.stringify(payload);
  return {
    payload: text,
    signature: signWithDeviceKey(input.secret_key, text, DEVICE_REQUEST_CONTEXT),
  };
}

/**
 * Reads a device request, checking that it is well formed and signed by the key it asks to add.
 * Returns the payload, or a reason it cannot be used. Never throws.
 */
export function readDeviceRequest(
  request: ReadonlyDeep<DeviceRequest>,
): DeviceRequestPayload | string {
  let json: unknown;
  try {
    json = JSON.parse(request.payload);
  } catch {
    return "the request is not JSON";
  }
  const payload = DeviceRequestPayload.type(json);
  if (payload instanceof type.errors) return `the request is not valid: ${payload.summary}`;
  if (
    !verifyDeviceSignature(
      payload.device.public_key,
      request.payload,
      request.signature,
      DEVICE_REQUEST_CONTEXT,
    )
  ) {
    return "the request is not signed by the device it names";
  }
  return payload;
}

/** How long a request waits for a device on the account to approve it. */
export const DEVICE_REQUEST_TTL_MS = 7 * 24 * 60 * 60_000;
/** The most requests one user can have waiting; the oldest goes when another comes. */
export const MAX_DEVICE_REQUESTS = 10;

/** A stored request with the payload it reads as. */
export type ReadableDeviceRequest = { request: DeviceRequest; payload: DeviceRequestPayload };

/**
 * The rules a server keeps device requests by, shared so that the server and the web tests' fake
 * server cannot drift apart: the requests that still read, verify and had not expired at `now`, in
 * the order given (oldest first, as stored).
 */
export function liveDeviceRequests(
  requests: ReadonlyDeep<DeviceRequest[]>,
  now: number,
): ReadableDeviceRequest[] {
  const cutoff = now - DEVICE_REQUEST_TTL_MS;
  const live: ReadableDeviceRequest[] = [];
  for (const request of requests) {
    const payload = readDeviceRequest(request);
    if (typeof payload !== "string" && payload.requested_at > cutoff) {
      live.push({ request: { ...request }, payload });
    }
  }
  return live;
}

/**
 * Checks a new device's request to join `userId`'s account. Returns it with its payload, or why a
 * server refuses it, with the HTTP status: it does not verify (400), it is for another user (403),
 * or its device is already on the account (409).
 */
export function checkNewDeviceRequest(
  userId: UserId,
  account: ReadonlyDeep<Pick<UserAccount, "devices">>,
  request: ReadonlyDeep<DeviceRequest>,
):
  | { ok: true; readable: ReadableDeviceRequest }
  | { ok: false; status: 400 | 403 | 409; reason: string } {
  const payload = readDeviceRequest(request);
  if (typeof payload === "string") return { ok: false, status: 400, reason: payload };
  if (payload.user_id !== userId) {
    return { ok: false, status: 403, reason: "This request is for another user." };
  }
  if (account.devices.some((d) => d.device_id === payload.device.device_id)) {
    return { ok: false, status: 409, reason: "This device is already on the account." };
  }
  return { ok: true, readable: { request: { ...request }, payload } };
}

/**
 * `waiting` with `added` in place of any earlier request from the same device, keeping only the
 * newest `MAX_DEVICE_REQUESTS`.
 */
export function addDeviceRequest(
  waiting: ReadonlyDeep<ReadableDeviceRequest[]>,
  added: ReadonlyDeep<ReadableDeviceRequest>,
): ReadableDeviceRequest[] {
  const deviceId = added.payload.device.device_id;
  return [...waiting, added]
    .filter((r) => r === added || r.payload.device.device_id !== deviceId)
    .slice(-MAX_DEVICE_REQUESTS)
    .map((r) => ({
      request: { ...r.request },
      payload: { ...r.payload, device: { ...r.payload.device } },
    }));
}

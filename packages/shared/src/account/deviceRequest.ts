import { type } from "arktype";
import type { ReadonlyDeep } from "type-fest";
import { Base64Url } from "../crypto/base64.ts";
import { signWithDeviceKey, verifyDeviceSignature } from "../crypto/deviceKeys.ts";
import { DeviceKey } from "../types/account.ts";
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

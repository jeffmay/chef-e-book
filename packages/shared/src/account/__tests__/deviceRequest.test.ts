import { describe, expect, it } from "vitest";
import { testDevice, testUser } from "../../fixtures/account.ts";
import { readDeviceRequest, signDeviceRequest } from "../deviceRequest.ts";

const ADA = testUser("ada", "Ada");
const TABLET = testDevice("tablet", 9);

describe("device requests", () => {
  it("reads back what the new device signed", () => {
    const request = signDeviceRequest({
      user_id: ADA.user_id,
      device: TABLET.key,
      secret_key: TABLET.secret_key,
      requested_at: 1_234,
    });
    expect(readDeviceRequest(request)).toEqual({
      format: "chefe_device_request",
      user_id: ADA.user_id,
      device: TABLET.key,
      requested_at: 1_234,
    });
  });

  it("refuses a request signed by a key other than the one it names", () => {
    const request = signDeviceRequest({
      user_id: ADA.user_id,
      device: TABLET.key,
      secret_key: testDevice("other", 4).secret_key,
    });
    expect(readDeviceRequest(request)).toBe("the request is not signed by the device it names");
  });

  it("refuses a payload changed after signing", () => {
    const request = signDeviceRequest({
      user_id: ADA.user_id,
      device: TABLET.key,
      secret_key: TABLET.secret_key,
    });
    const payload: unknown = JSON.parse(request.payload);
    const changed = {
      ...request,
      payload: JSON.stringify({ ...Object(payload), requested_at: 99 }),
    };
    expect(readDeviceRequest(changed)).toBe("the request is not signed by the device it names");
  });

  it("refuses a payload that is not JSON, or has extra keys", () => {
    expect(readDeviceRequest({ payload: "{", signature: "AA" })).toBe("the request is not JSON");
    const extra = JSON.stringify({
      format: "chefe_device_request",
      user_id: ADA.user_id,
      device: TABLET.key,
      requested_at: 1,
      admin: true,
    });
    expect(readDeviceRequest({ payload: extra, signature: "AA" })).toMatch(
      /^the request is not valid/,
    );
  });
});

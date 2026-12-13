import { describe, expect, it } from "vitest";
import { testDevice, testUser } from "../../fixtures/account.ts";
import {
  addDeviceRequest,
  checkNewDeviceRequest,
  DEVICE_REQUEST_TTL_MS,
  liveDeviceRequests,
  MAX_DEVICE_REQUESTS,
  readDeviceRequest,
  signDeviceRequest,
  type ReadableDeviceRequest,
} from "../deviceRequest.ts";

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

describe("the rules device requests are kept by", () => {
  const NOW = 1_800_000_000_000;
  const request = (name: string, seedByte: number, requestedAt = NOW) => {
    const device = testDevice(name, seedByte);
    return signDeviceRequest({
      user_id: ADA.user_id,
      device: device.key,
      secret_key: device.secret_key,
      requested_at: requestedAt,
    });
  };
  const readable = (r: ReturnType<typeof request>): ReadableDeviceRequest => {
    const checked = checkNewDeviceRequest(ADA.user_id, { devices: [] }, r);
    if (!checked.ok) throw new Error(checked.reason);
    return checked.readable;
  };

  it("keeps the requests that verify and have not expired, in order", () => {
    const fresh = request("tablet", 9, NOW - DEVICE_REQUEST_TTL_MS + 1);
    const expired = request("phone", 8, NOW - DEVICE_REQUEST_TTL_MS);
    const forged = { ...request("laptop", 7), signature: request("other", 6).signature };
    const latest = request("watch", 5);
    expect(liveDeviceRequests([fresh, expired, forged, latest], NOW).map((r) => r.request)).toEqual(
      [fresh, latest],
    );
  });

  it("accepts a new device's request", () => {
    const r = request("tablet", 9);
    expect(checkNewDeviceRequest(ADA.user_id, { devices: [] }, r)).toEqual({
      ok: true,
      readable: { request: r, payload: readDeviceRequest(r) },
    });
  });

  it("refuses a request that does not verify, is for another user, or names a device already on the account", () => {
    const forged = { ...request("tablet", 9), signature: request("other", 6).signature };
    expect(checkNewDeviceRequest(ADA.user_id, { devices: [] }, forged)).toMatchObject({
      ok: false,
      status: 400,
    });
    expect(
      checkNewDeviceRequest(testUser("bea", "Bea").user_id, { devices: [] }, request("tablet", 9)),
    ).toEqual({ ok: false, status: 403, reason: "This request is for another user." });
    expect(
      checkNewDeviceRequest(ADA.user_id, { devices: [TABLET.key] }, request("tablet", 9)),
    ).toEqual({ ok: false, status: 409, reason: "This device is already on the account." });
  });

  it("replaces an earlier request from the same device", () => {
    const earlier = readable(request("tablet", 9, NOW - 1));
    const phone = readable(request("phone", 8));
    const again = readable(request("tablet", 9));
    expect(addDeviceRequest([earlier, phone], again).map((r) => r.request)).toEqual([
      phone.request,
      again.request,
    ]);
  });

  it(`keeps only the newest ${MAX_DEVICE_REQUESTS}`, () => {
    const all = Array.from({ length: MAX_DEVICE_REQUESTS + 1 }, (_, i) =>
      readable(request(`d${i}`, 20 + i)),
    );
    const kept = all.slice(0, -1).reduce<ReadableDeviceRequest[]>(addDeviceRequest, []);
    const last = all[MAX_DEVICE_REQUESTS];
    if (last === undefined) throw new Error("expected a last request");
    expect(addDeviceRequest(kept, last).map((r) => r.request)).toEqual(
      all.slice(1).map((r) => r.request),
    );
  });
});

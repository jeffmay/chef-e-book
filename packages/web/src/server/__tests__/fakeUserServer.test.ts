import {
  DEVICE_REQUEST_TTL_MS,
  ServerUrl,
  signDeviceRequest,
  testDevice,
  testUser,
  testUserDoc,
} from "@recipe-book/shared";
import { describe, expect, it } from "vitest";
import { fakeUserServer } from "./fakeUserServer.ts";

const SERVER = ServerUrl.type.assert("https://sync.example.com");
const NOW = 1_800_000_000_000;
const ADA = testUser("ada", "Ada");
const TABLET = testDevice("tablet", 9);

/** A fake server where Ada has an account and is logged in, at `clock.now`. */
function setUp() {
  const clock = { now: NOW };
  const fake = fakeUserServer(SERVER, { now: () => clock.now });
  fake.seed(ADA.user_id, testUserDoc(ADA));
  fake.state.session = ADA.user_id;
  return { fake, clock };
}

const tabletRequest = (requestedAt = NOW) =>
  signDeviceRequest({
    user_id: ADA.user_id,
    device: TABLET.key,
    secret_key: TABLET.secret_key,
    requested_at: requestedAt,
  });

describe("fakeUserServer device requests", () => {
  it("keeps one request per device, as the real server does", async () => {
    const { fake } = setUp();
    expect(await fake.api.requestDevice(tabletRequest(NOW - 1))).toEqual({ ok: true, value: null });
    const again = tabletRequest();
    expect(await fake.api.requestDevice(again)).toEqual({ ok: true, value: null });
    expect(await fake.api.deviceRequests()).toEqual({ ok: true, value: { requests: [again] } });
  });

  it("refuses a device already on the account", async () => {
    const { fake } = setUp();
    const own = signDeviceRequest({
      user_id: ADA.user_id,
      device: ADA.device.key,
      secret_key: ADA.device.secret_key,
      requested_at: NOW,
    });
    expect(await fake.api.requestDevice(own)).toEqual({
      ok: false,
      status: 409,
      error: "This device is already on the account.",
    });
  });

  it("forgets a request once it expires", async () => {
    const { fake, clock } = setUp();
    await fake.api.requestDevice(tabletRequest());
    clock.now = NOW + DEVICE_REQUEST_TTL_MS;
    expect(await fake.api.deviceRequests()).toEqual({ ok: true, value: { requests: [] } });
  });
});
